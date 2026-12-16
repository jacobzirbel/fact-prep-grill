#!/usr/bin/env node
// prep.js: the only write path for fact-prep and grilling.
//
//   node ~/.claude/skills/fact-prep/prep.js <task folder>/.prep/<ticket> <<'EOF'
//   @facts
//   - F20 Retries live in the client. (Q4)
//   - F21 Retries are per-user. (replaces F12)
//   @questions
//   Q6 Who owns retry limits?
//   Product or engineering?
//   -> Product
//   Q7 Where should retry state live?
//   A) Client memory: simple, but lost on reload
//   B) Server table: survives reload, needs a migration
//   -> B, because reload loss breaks the main flow.
//   @pm
//   Q3 Who sets the retry cap? [Product]
//   @oos
//   F15
//   Q5
//   Bulk retry UI
//   EOF
//
// The model numbers new facts and questions itself, going on from the
// "Next:" numbers in the status line; the script refuses a batch that skips
// or repeats a number. A new ticket starts at F1, Q1, G1.
// Each new fact is written "- F5 <fact>" and gets an unticked box:
// "- [ ] **F5** ...". Only the user ticks it, once they have read the fact
// and agree.
// Questions are written plain: a "Q6 <title>" line, then body lines ("A) ..."
// for options), then one "-> <recommendation>" line. The script adds the
// emoji, bold, blank lines, "ANSWER Qn:" line and "---" separators.
// @grill takes the same shape as @questions, numbered G, for grilling.
// Status line and "To record:" name facts and questions by number only; the
// model numbered them, so it doesn't need their text back.
//
// The user writes in the files:
//   ANSWER Qn: <text>      after the question, in questions.md (Gn: grilling.md)
//   CORRECTION Fn: <text>  in facts.md, on a fact that is wrong
//   COMMENT Fn: <text>     in facts.md, on a ticked fact
//
// One call per message. Every section is optional; with no input it only
// prints status. It checks everything first and writes nothing if any check
// fails. Then it:
//   - appends @facts, @questions and @grill to facts.md, questions.md and
//     grilling.md under one "### Batch N" header
//   - strikes every fact named by "(replaces Fn)"
//   - appends each @pm line to pm-questions.md as "#<ticket> <line>"
//   - for an @oos fact number, marks the fact "(out of scope)" and logs its
//     text; a question number logs its title; any other line is logged as is
//   - prints what it wrote, the status line, and under "To record:" what the
//     user wrote in the files that is not recorded yet: answers on open
//     questions, corrections on live facts, and comments not printed before.
//     A printed comment is marked "COMMENT Fn (seen):", so it prints once.
//     Two kinds print on every call until the user fixes them: a correction
//     or comment naming a fact that isn't in facts.md ("F99 (not in
//     facts.md) ..."), and one in the wrong shape ("? unparsed: <line>").
//     A tick may be [x] or [X].
//   - commits the touched files if the task folder is in a git repo
// Status line:
//   Open:            questions not closed and not waiting on PM
//   Waiting on PM:   questions logged in pm-questions.md
//   Unconfirmed:     live facts with neither a tick nor a correction
//   Next:            the numbers the next new fact, Q and G question take
// A question is closed once a fact ends in (Qn) or (Gn), or it is logged in
// out-of-scope.md. A fact is live until it is struck or out of scope.
// pm-questions.md and out-of-scope.md live in .prep/, shared by the tickets
// beside them.
//
//   prep.js --peek <task folder>/.prep/<ticket>
// prints exactly what a call with no input would, without reading stdin,
// marking comments seen, or writing anything. The editor extension uses it; a
// model never should, since a comment it peeks at would print again.
//
// Line handling follows the bash version this replaced: the files are split on
// "\n" only, and a "\r" stays part of its line.
'use strict';
const fs = require('fs');
const path = require('path');
const cp = require('child_process');

class Die extends Error {}
const die = (msg) => { throw new Die(msg); };

// ── Small helpers ────────────────────────────────────────────────────────────

const SPACE = /[ \t\n\v\f\r]/g;
const blank = (s) => s.replace(SPACE, '') === '';
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The file's lines, split on "\n" only; a final newline adds no empty line. */
function linesOf(text) {
  if (text === '') return [];
  const lines = text.split('\n');
  if (text.endsWith('\n')) lines.pop();
  return lines;
}
const read = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '');
const fileLines = (file) => linesOf(read(file));
const isFile = (file) => { try { return fs.statSync(file).isFile(); } catch { return false; } };
const nonEmpty = (file) => { try { return fs.statSync(file).size > 0; } catch { return false; } };

/** Rewrites each line of a file with fn, keeping everything else as is. */
function rewrite(file, fn) {
  const text = read(file);
  const lines = text.split('\n');
  fs.writeFileSync(file, lines.map(fn).join('\n'));
}

/** The largest number in any match of re (global) across the files, 0 if none. */
function highest(re, ...files) {
  let max = 0;
  const all = files.map(read).join('');
  for (const line of linesOf(all)) {
    for (const m of line.matchAll(re)) {
      for (const d of m[0].matchAll(/[0-9]+/g)) max = Math.max(max, Number(d[0]));
    }
  }
  return max;
}

/** "Q1–Q3, Q7" from sorted numbers. */
function ranges(p, nums) {
  const out = [];
  let start = null;
  let prev = null;
  for (const n of [...nums, null]) {
    if (prev !== null && n !== null && n === prev + 1) { prev = n; continue; }
    if (start !== null) out.push(start === prev ? `${p}${start}` : `${p}${start}–${p}${prev}`);
    start = n;
    prev = n;
  }
  return out.join(', ');
}

/** "F3" for one number, "F3–F5" for several (first to last). */
function span(p, nums) {
  if (nums.length === 0) return '';
  if (nums.length === 1) return `${p}${nums[0]}`;
  return `${p}${nums[0]}–${p}${nums[nums.length - 1]}`;
}

const numeric = (a, b) => a - b;

// ── Arguments ────────────────────────────────────────────────────────────────

function main(argv) {
  let peek = false;
  if (argv[0] === '--peek') { peek = true; argv = argv.slice(1); }
  if (argv.length !== 1) die('usage: prep.sh [--peek] <task folder>/.prep/<ticket> < batch');
  const arg = argv[0];
  const given = arg.endsWith('/') ? arg.slice(0, -1) : arg;
  const ticket = path.basename(given);
  const prepDir = path.dirname(given);
  if (path.basename(prepDir) !== '.prep') die(`path must end in .prep/<ticket>, got ${arg}`);
  let root = path.dirname(prepDir);
  try { if (!fs.statSync(root).isDirectory()) throw 0; } catch { die(`task folder ${root} does not exist`); }
  root = path.resolve(root);
  const ticketDir = path.join(root, '.prep', ticket);

  const factsFile = path.join(ticketDir, 'facts.md');
  const questionsFile = path.join(ticketDir, 'questions.md');
  const grillFile = path.join(ticketDir, 'grilling.md');
  const pmFile = path.join(root, '.prep', 'pm-questions.md');
  const oosFile = path.join(root, '.prep', 'out-of-scope.md');
  const qfile = (p) => (p === 'Q' ? questionsFile : grillFile);
  const anyTicketFile = () => isFile(factsFile) || isFile(questionsFile) || isFile(grillFile);

  const touched = new Set();
  const out = [];
  const print = (s) => out.push(s + '\n');

  // ── Read the sections ──────────────────────────────────────────────────────
  const sec = { facts: '', questions: '', grill: '', pm: '', oos: '' };
  if (!peek) {
    let input = '';
    try { input = fs.readFileSync(0, 'utf8'); } catch (e) { if (e.code !== 'EOF' && e.code !== 'EAGAIN') throw e; }
    let section = '';
    for (const line of linesOf(input)) {
      if (/^@(facts|questions|grill|pm|oos)$/.test(line)) { section = line.slice(1); continue; }
      if (!section) {
        if (blank(line)) continue;
        die(`text before the first @section: ${line}`);
      }
      sec[section] += line + '\n';
    }
  }
  // Leading empty lines and trailing newlines go; whitespace-only lines stay.
  const trim = (s) => s.replace(/^\n+/, '').replace(/\n+$/, '');
  let facts = trim(sec.facts);
  let questions = trim(sec.questions);
  let grill = trim(sec.grill);
  const pm = sec.pm;
  const oos = sec.oos;

  // ── Lookups ────────────────────────────────────────────────────────────────

  /** The fact's lines from facts.md, joined, or ''. */
  const factLine = (n) => {
    const re = new RegExp(`^- \\[[ xX]\\] (~~)?\\*\\*F${n}\\*\\* `);
    return fileLines(factsFile).filter((l) => re.test(l)).join('\n');
  };
  /** The question's heading lines from its file, joined, or ''. */
  const questionLine = (p, n) => {
    const re = new RegExp(`^❓ \\*\\*${p}${n}\\*\\*`);
    return fileLines(qfile(p)).filter((l) => re.test(l)).join('\n');
  };
  /** In its file, or in this batch. */
  const exists = (p, n) => {
    const re = new RegExp(`^❓ \\*\\*${p}${n}\\*\\*`);
    const batch = p === 'G' ? grill : questions;
    return questionLine(p, n) !== '' || batch.split('\n').some((l) => re.test(l));
  };
  /** Is "#<ticket> <p><n>" logged in the shared file? */
  const logged = (file, p, n) => {
    const re = new RegExp(`^#${escapeRe(ticket)} ${p}${n}( |$)`);
    return fileLines(file).some((l) => re.test(l));
  };
  /** Answered by a fact, or out of scope. */
  const closed = (p, n) => {
    const re = new RegExp(`^- \\[[ xX]\\] [\\s\\S]*\\(${p}${n}\\)`);
    return fileLines(factsFile).some((l) => re.test(l)) || logged(oosFile, p, n);
  };

  /** Everything facts.md says: facts, notes on them, and notes in the wrong shape. */
  function scanFacts() {
    const order = [];
    const text = new Map();
    const dead = new Map();
    const ticked = new Map();
    const corrected = new Set();
    const notes = [];
    const unparsed = [];
    for (const raw of fileLines(factsFile)) {
      const l = raw.replace(/\r$/, '');
      if (/^- \[[ xX]\] (~~)?\*\*F[0-9]+\*\* /.test(l)) {
        const id = l.replace(/^- \[[ xX]\] (~~)?\*\*/, '').replace(/\*\*[\s\S]*/, '');
        if (!text.has(id)) order.push(id);
        text.set(id, l.replace(/^- \[[ xX]\] (~~)?\*\*F[0-9]+\*\* /, ''));
        dead.set(id, /^- \[[ xX]\] ~~/.test(l) || /\(out of scope\)$/.test(l));
        ticked.set(id, /^- \[[xX]\]/.test(l));
        continue;
      }
      if (/^(CORRECTION|COMMENT) F[0-9]+:/.test(l)) {
        const kind = l.slice(0, l.indexOf(' '));
        const id = l.replace(/^[A-Z]+ /, '').replace(/:[\s\S]*/, '');
        notes.push({ kind, id, text: l.replace(/^[^:]*:[ \t]*/, '') });
        if (kind === 'CORRECTION') corrected.add(id);
        continue;
      }
      // Something meant as a correction or comment, in the wrong shape:
      // indented, list-prefixed, lowercase, or missing its fact number.
      if (/^[ \t>*-]*(\[[ X]\] )?(CORRECTION|COMMENT)/.test(l.toUpperCase())
          && !/^COMMENT F[0-9]+ \(seen\):/.test(l)) {
        unparsed.push(l);
      }
    }
    const unconfirmed = order
      .filter((id) => !dead.get(id) && !ticked.get(id) && !corrected.has(id))
      .map((id) => Number(id.slice(1)));
    const record = [];
    const comments = [];
    for (const n of notes) {
      if (!text.has(n.id)) { record.push(`${n.id} (not in facts.md) ${n.kind}: ${n.text}`); continue; }
      // A correction is moot once its fact is struck or out of scope; a
      // comment still prints once.
      if (dead.get(n.id) && n.kind !== 'COMMENT') continue;
      record.push(`${n.id} ${n.kind}: ${n.text}`);
      if (n.kind === 'COMMENT') comments.push(Number(n.id.slice(1)));
    }
    for (const u of unparsed) record.push(`? unparsed: ${u}`);
    return { unconfirmed, record, comments };
  }

  const nextIds = () => `Next: F${highest(/\*\*F[0-9]+\*\*/g, factsFile) + 1}, `
    + `Q${highest(/^❓ \*\*Q[0-9]+\*\*/g, questionsFile) + 1}, `
    + `G${highest(/^❓ \*\*G[0-9]+\*\*/g, grillFile) + 1}.`;

  /** Open questions, those waiting on PM, and unconfirmed facts; '' with no ticket files. */
  function statusLine() {
    if (!anyTicketFile()) return '';
    const openParts = [];
    const pmParts = [];
    for (const p of ['Q', 'G']) {
      const f = qfile(p);
      if (!isFile(f)) continue;
      const re = new RegExp(`^❓ \\*\\*${p}([0-9]+)\\*\\*`);
      const all = fileLines(f).map((l) => re.exec(l)).filter(Boolean).map((m) => Number(m[1])).sort(numeric);
      const open = [];
      const pmq = [];
      for (const n of all) {
        if (closed(p, n)) continue;
        if (logged(pmFile, p, n)) { pmq.push(n); continue; }
        open.push(n);
      }
      if (open.length) openParts.push(ranges(p, open));
      if (pmq.length) pmParts.push(ranges(p, pmq));
    }
    let line = openParts.length ? `Open: ${openParts.join(', ')}` : 'Open: none';
    if (pmParts.length) line += `. Waiting on PM: ${pmParts.join(', ')}`;
    const unconf = scanFacts().unconfirmed.sort(numeric);
    if (unconf.length) line += `. Unconfirmed: ${ranges('F', unconf)}`;
    return `${line}. ${nextIds()}`;
  }

  /** The filled ANSWER blocks of one question file, as [id, line] pairs; id only on a block's first line. */
  function answerBlocks(p) {
    const rows = [];
    let id = '';
    let buf = [];
    let inAns = false;
    const flush = () => {
      if (id !== '') buf.forEach((b, i) => rows.push([i === 0 ? id : '', i === 0 ? `ANSWER: ${b}` : b]));
      id = '';
      buf = [];
    };
    const ansRe = new RegExp(`^ANSWER ${p}[0-9]+:`);
    for (const raw of fileLines(qfile(p))) {
      const l = raw.replace(/\r$/, '');
      if (l.startsWith('❓ ')) { flush(); inAns = false; continue; }
      if (ansRe.test(l)) {
        flush();
        const s = l.slice('ANSWER '.length);
        id = s.replace(/:[\s\S]*/, '');
        const first = s.replace(/^[^:]*:[ \t]*/, '');
        if (first !== '') buf.push(first);
        inAns = true;
        continue;
      }
      if (/^---[ \t]*$/.test(l) || /^### /.test(l)) { flush(); inAns = false; continue; }
      if (inAns && !/^[ \t]*$/.test(l)) buf.push(l);
    }
    flush();
    return rows;
  }

  /** Prints "To record:", then marks the comments it printed as seen. */
  function pending() {
    const scan = scanFacts();
    // Facts first: a correction can change what an answer rests on.
    const lines = [...scan.record];
    let keep = false;
    for (const p of ['Q', 'G']) {
      if (!isFile(qfile(p))) continue;
      for (const [id, rest] of answerBlocks(p)) {
        if (id) {
          const n = id.slice(p.length);
          keep = !(closed(p, n) || logged(pmFile, p, n));
          if (keep) lines.push(`${id} ${rest}`);
        } else if (keep) {
          lines.push(`  ${rest}`);
        }
      }
    }
    if (lines.length) print(`To record:\n${lines.join('\n')}`);

    if (peek) return;
    const seen = [...new Set(scan.comments)].sort(numeric);
    if (seen.length === 0) return;
    rewrite(factsFile, (l) => {
      for (const n of seen) {
        const pre = `COMMENT F${n}:`;
        if (l.startsWith(pre)) return `COMMENT F${n} (seen):${l.slice(pre.length)}`;
      }
      return l;
    });
    touched.add(factsFile);
  }

  /** Commits the touched files, if the task folder is in a git repo. */
  function commit(message) {
    if (touched.size === 0) return;
    const inside = cp.spawnSync('git', ['-C', root, 'rev-parse', '--is-inside-work-tree'], { stdio: 'ignore' });
    if (inside.error || inside.status !== 0) return;
    const files = [...touched].sort();
    // autocrlf off: the files stay LF in the repo, and Git for Windows stops
    // warning about line endings on every call.
    const git = (...args) => cp.spawnSync('git', ['-C', root, '-c', 'core.autocrlf=false', ...args],
      { stdio: ['ignore', 'inherit', 'inherit'] });
    const add = git('add', '--', ...files);
    const ok = !add.error && add.status === 0
      && ((c) => !c.error && c.status === 0)(git('commit', '-q', '-m', message, '--', ...files));
    if (!ok) process.stderr.write('prep.sh: written, but the git commit failed\n');
  }

  const finish = () => process.stdout.write(out.join(''));

  // ── Status only ────────────────────────────────────────────────────────────
  if (peek) {
    const s = statusLine();
    if (s) print(s);
    pending();
    return finish();
  }
  if (!facts && !questions && !grill && blank(pm) && blank(oos)) {
    if (!anyTicketFile()) die(`nothing for ${ticket} yet, and nothing to write. A new ticket starts at F1, Q1, G1`);
    const s = statusLine();
    if (s) print(s);
    pending();
    finish();
    return commit(`#${ticket} Comments seen.`);
  }

  // ── Check ──────────────────────────────────────────────────────────────────
  if ((facts + questions + grill).split('\n').some((l) => /^### Batch/.test(l))) {
    die("leave out '### Batch' headers; prep.sh writes them");
  }
  const newFacts = [];
  const replaces = [];
  const newQ = [];
  const newG = [];
  const oosFacts = [];
  const oosQs = [];

  // Check the model's numbers, box the new facts and format the questions.
  if (facts) {
    let n = highest(/\*\*F[0-9]+\*\*/g, factsFile);
    const boxed = [];
    for (const line of facts.split('\n')) {
      if (line === '') continue;
      if (/^- \[[ xX]\]/.test(line)) die(`leave out the checkbox; prep.sh adds it: ${line}`);
      const m = /^- F([0-9]+) ([\s\S]+)/.exec(line);
      if (!m) die(`a fact line must look like '- F${n + 1} <fact>', got: ${line}`);
      if (m[1] !== String(n + 1)) die(`facts must continue from F${n + 1}, got F${m[1]}`);
      n += 1;
      boxed.push(`- [ ] **F${n}** ${m[2]}`);
    }
    facts = boxed.join('\n');
  }
  if (questions) questions = render('Q', 'questions', highest(/^❓ \*\*Q[0-9]+\*\*/g, questionsFile) + 1, questions);
  if (grill) grill = render('G', 'grill', highest(/^❓ \*\*G[0-9]+\*\*/g, grillFile) + 1, grill);

  const seenFacts = new Set();
  for (const l of fileLines(factsFile)) {
    if (/^- \[[ xX]\] \*\*F[0-9]+\*\* /.test(l)) {
      seenFacts.add(l.replace(/^- \[[ xX]\] \*\*F[0-9]+\*\* /, '').replace(/ \(out of scope\)$/, ''));
    }
  }
  if (facts) {
    let next = highest(/\*\*F[0-9]+\*\*/g, factsFile) + 1;
    for (const line of facts.split('\n')) {
      if (line === '') continue;
      const m = /^- \[ \] \*\*F([0-9]+)\*\* [\s\S]+/.exec(line);
      if (!m) die(`a fact line must look like '- [ ] **F${next}** <fact>', got: ${line}`);
      const n = Number(m[1]);
      if (n !== next) die(`facts must continue from F${next}, got F${n}`);
      newFacts.push(n);
      next = n + 1;
      const text = line.slice(line.indexOf('** ') + 3);
      const cite = /\(([QG])([0-9]+)\)/.exec(text);
      if (cite && !exists(cite[1], cite[2])) {
        die(`F${n} answers ${cite[1]}${cite[2]}, which is not in ${path.basename(qfile(cite[1]))}`);
      }
      if (seenFacts.has(text)) die(`F${n} repeats an existing fact word for word: ${text}`);
      seenFacts.add(text);
      const rep = /\(replaces F([0-9]+)\)$/.exec(line);
      const rest = rep ? text.slice(0, text.length - rep[0].length) : text;
      if (rest.includes('(replaces')) die(`F${n}: '(replaces Fn)' must end the line, once per fact, got: ${line}`);
      if (rep) {
        const old = rep[1];
        const existing = factLine(old);
        if (existing === '') die(`F${n} replaces F${old}, which is not in facts.md`);
        if (existing.includes('~~')) die(`F${old} is already struck`);
        replaces.push([old, n]);
      }
    }
  }

  const checkNew = (p, secName, input, ids) => {
    let next = highest(new RegExp(`^❓ \\*\\*${p}[0-9]+\\*\\*`, 'g'), qfile(p)) + 1;
    const lines = input.split('\n');
    for (const line of lines) {
      const m = /^❓ \*\*([A-Z])([0-9]+)\*\*/.exec(line);
      if (!m) continue;
      if (m[1] !== p) die(`@${secName} takes ${p} questions, got ${m[1]}${m[2]}`);
      const n = Number(m[2]);
      if (n !== next) die(`questions must continue from ${p}${next}, got ${p}${n}`);
      if (!lines.includes(`ANSWER ${p}${n}:`)) die(`${p}${n} has no 'ANSWER ${p}${n}:' line`);
      ids.push(n);
      next = n + 1;
    }
    if (ids.length === 0) die(`@${secName} holds no '❓ **${p}<n>**' question`);
  };
  if (questions) checkNew('Q', 'questions', questions, newQ);
  if (grill) checkNew('G', 'grill', grill, newG);

  for (const line of pm.split('\n')) {
    if (blank(line)) continue;
    const m = /^([QG])([0-9]+) [\s\S]+/.exec(line);
    if (!m) die(`a @pm line must start with its question, like 'Q7 <question> [<rec>]', got: ${line}`);
    const [, p, q] = m;
    if (!exists(p, q)) die(`@pm names ${p}${q}, which is not in ${path.basename(qfile(p))}`);
    if (logged(pmFile, p, q)) die(`${p}${q} is already waiting on PM`);
  }

  for (const line of oos.split('\n')) {
    if (/^[ \t\n\v\f\r]*[FQG][0-9]+/.test(line) && !/^[FQG][0-9]+$/.test(line)) {
      die(`an @oos fact or question is its number alone, like F15 or Q5, got: ${line}`);
    }
    let m = /^([QG])([0-9]+)$/.exec(line);
    if (m) {
      const [, p, q] = m;
      if (questionLine(p, q) === '') die(`@oos names ${p}${q}, which is not in ${path.basename(qfile(p))}`);
      if (logged(oosFile, p, q)) die(`${p}${q} is already out of scope`);
      oosQs.push(`${p}${q}`);
      continue;
    }
    m = /^F([0-9]+)$/.exec(line);
    if (!m) continue;
    const n = m[1];
    const existing = factLine(n);
    if (existing === '') die(`@oos names F${n}, which is not in facts.md`);
    if (existing.includes('~~')) die(`F${n} is struck; it cannot go out of scope`);
    if (existing.endsWith('(out of scope)')) die(`F${n} is already out of scope`);
    oosFacts.push(n);
  }

  // ── Write ──────────────────────────────────────────────────────────────────
  fs.mkdirSync(ticketDir, { recursive: true });
  let batch = 0;
  let oosText = false;

  const appendBatch = (file, content) => {
    if (nonEmpty(file)) fs.appendFileSync(file, '\n');
    fs.appendFileSync(file, `### Batch ${batch}\n\n${content}\n`);
    touched.add(file);
  };
  if (facts || questions || grill) {
    batch = highest(/^### Batch [0-9]+$/g, factsFile, questionsFile, grillFile) + 1;
    if (facts) appendBatch(factsFile, facts);
    if (questions) appendBatch(questionsFile, questions);
    if (grill) appendBatch(grillFile, grill);
  }

  for (const [old, n] of replaces) {
    const re = new RegExp(`^- (\\[[ xX]\\]) (\\*\\*F${old}\\*\\* [\\s\\S]*)$`);
    rewrite(factsFile, (l) => l.replace(re, `- $1 ~~$2~~ replaced by F${n}`));
  }

  for (const line of pm.split('\n')) {
    if (blank(line)) continue;
    fs.appendFileSync(pmFile, `#${ticket} ${line}\n`);
    touched.add(pmFile);
  }

  for (const line of oos.split('\n')) {
    if (blank(line)) continue;
    let m;
    if ((m = /^F([0-9]+)$/.exec(line))) {
      const n = m[1];
      const prefix = new RegExp(`^- \\[[ xX]\\] \\*\\*F${n}\\*\\* `);
      const text = factLine(n).split('\n').map((l) => l.replace(prefix, '')).join('\n').replace(/\n+$/, '');
      rewrite(factsFile, (l) => (prefix.test(l) ? `${l} (out of scope)` : l));
      fs.appendFileSync(oosFile, `#${ticket} F${n} ${text}\n`);
      touched.add(factsFile);
    } else if ((m = /^([QG])([0-9]+)$/.exec(line))) {
      const [, p, n] = m;
      const title = questionLine(p, n).split('\n')
        .map((l) => l.replace(/^❓ \*\*[QG][0-9]+\*\* - /, '').replace(/^\*\*([^*]+)\*\*[\s\S]*/, '$1'))
        .join('\n').replace(/\n+$/, '');
      fs.appendFileSync(oosFile, `#${ticket} ${p}${n} ${title}\n`);
    } else {
      fs.appendFileSync(oosFile, `#${ticket} ${line}\n`);
      oosText = true;
    }
    touched.add(oosFile);
  }
  if (replaces.length) touched.add(factsFile);

  // ── Report and commit ──────────────────────────────────────────────────────
  const parts = [span('F', newFacts), span('Q', newQ), span('G', newG)].filter(Boolean);
  let summary = '';
  if (batch) summary = `Batch ${batch}: ${parts.join(', ')} appended.`;
  for (const [old] of replaces) summary += ` Struck F${old}.`;
  for (const n of oosFacts) summary += ` F${n} out of scope.`;
  for (const x of oosQs) summary += ` ${x} out of scope.`;
  if (!blank(pm)) summary += ' pm-questions.md appended.';
  if (oosText) summary += ' out-of-scope.md appended.';
  summary = summary.replace(/^ /, '');
  const written = summary;
  const status = statusLine();
  if (status) summary += ` ${status}`;
  print(summary);
  pending();
  finish();
  commit(`#${ticket} ${written}`);
}

/** Plain questions -> numbered markdown, starting at <p><num>. */
function render(p, secName, num, input) {
  const out = [];
  let count = 0;
  let id = '';
  let title = '';
  let body = [];
  let rec = '';
  let inRec = false;
  const optRe = /^[A-Z]\) /;
  const flush = () => {
    if (id === '') return;
    if (rec === '') die(`${id} has no '-> <recommendation>' line`);
    if (count++) out.push('\n---\n\n');
    let s = `❓ **${id}** - **${title}**:`;
    let i = 0;
    if (body.length >= 1 && !optRe.test(body[0])) { s += ` ${body[0]}`; i = 1; }
    out.push(s + '\n');
    let prevOpt = false;
    for (; i < body.length; i++) {
      let line = body[i];
      const opt = optRe.test(line);
      if (opt) line = `- **${line.slice(0, 2)}**${line.slice(2)}`;
      if (!(opt && prevOpt)) out.push('\n');
      out.push(line + '\n');
      prevOpt = opt;
    }
    out.push(`\n➡️ ${rec}\n\nANSWER ${id}:\n`);
    id = '';
  };
  const headRe = new RegExp(`^${p}([0-9]+) `);
  for (const raw of input.split('\n')) {
    const line = raw.replace(/\r$/, '');
    if (/^[ \t]*$/.test(line)) continue;
    if (line.includes('❓') || line.includes('➡️') || /^ANSWER /.test(line)) {
      die(`write questions plain; prep.sh adds the formatting: ${line}`);
    }
    const h = headRe.exec(line);
    if (h) {
      if (h[1] !== String(num)) die(`questions must continue from ${p}${num}, got ${p}${h[1]}`);
      flush();
      id = `${p}${num++}`;
      title = line.slice(id.length + 1);
      body = [];
      rec = '';
      inRec = false;
      continue;
    }
    if (line.startsWith(`${p} `)) die(`number each question; the next is ${p}${num}: ${line}`);
    if (/^[QG][0-9]* /.test(line)) die(`@${secName} takes ${p} questions, got: ${line}`);
    if (id === '') die(`text before the first question in @${secName}: ${line}`);
    if (line.startsWith('->')) {
      if (rec !== '') die(`${id} has more than one -> line`);
      rec = line.replace(/^->[ \t]*/, '');
      inRec = true;
      continue;
    }
    if (inRec) { rec += `\n\n${line}`; continue; }
    body.push(line);
  }
  flush();
  return out.join('').replace(/\n+$/, '');
}

try {
  main(process.argv.slice(2));
} catch (e) {
  if (!(e instanceof Die)) throw e;
  process.stderr.write(`prep.sh: ${e.message}\n`);
  process.exitCode = 1;
}
