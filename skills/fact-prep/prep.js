#!/usr/bin/env node
// prep.js: the only write path for fact-prep, grilling and verify questions.
//
//   node ~/.claude/skills/fact-prep/prep.js <topic folder> <<'EOF'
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
//   @replies
//   F9 A store is the code that reads and writes the database.
//   Q5 A cap per user is the usual choice.
//   @pm
//   Q3
//   @oos
//   F15
//   Q5
//   Bulk retry UI
//   EOF
//
// A topic is any folder; its name is the topic's name. The files are looked for
// in that folder, and the PM files in the folder directly above it, nowhere else.
// The model numbers new facts and questions itself, going on from the
// "Next:" numbers in the status line; the script refuses a batch that skips
// or repeats a number. A new topic starts at F1, Q1, G1, V1.
// Each new fact is written "- F5 <fact>" and gets an unticked box:
// "- [ ] **F5** ...". Only the user ticks it, once they have read the fact
// and agree.
// Questions are written plain: a "Q6 <title>" line, then body lines ("A) ..."
// for options), then one "-> <recommendation>" line. The script adds the
// emoji, bold, blank lines, "ANSWER Qn:" line and "---" separators.
// @grill takes the same shape as @questions, numbered G, for grilling. @verify
// does too, numbered V, for the verify stage; each V question also has one line
// naming why the problem was missed, before its "-> " line:
//   Gap cause: branch never opened | wrong fact | shallow read | code changed since
// A verify that has nothing to ask holds the line "No problems found." instead,
// so that verify.md shows it ran.
// @drafts holds the fact each recommendation would become, "G3 <fact>", for every
// open Q and G question; a question may have several lines. The script shows
// them under the question as "Draft fact: ...". Once the user has accepted every
// recommendation, the next call turns the drafts into ticked facts by itself.
// Any other answer, or any later write by the model, drops them. A call that
// writes grilling questions prints how to do this.
// A fact citing "(src: path:12)" or "(src: path:12-30)" is refused if that file
// or line doesn't exist. Paths are relative to the folder the script runs in.
// Status line and "To record:" name facts and questions by number only; the
// model numbered them, so it doesn't need their text back.
//
// The user writes in the files:
//   ANSWER Qn: <text>      after the question, in questions.md (Gn: grilling.md,
//                          Vn: verify.md)
//   CORRECTION Fn: <text>  in facts.md, on a fact that is wrong
//   COMMENT Fn: <text>     in facts.md, on a ticked fact
//
// One call per message. Every section is optional; with no input it only
// prints status. It checks everything first and writes nothing if any check
// fails. Then it:
//   - appends @facts, @questions, @grill and @verify to facts.md, questions.md,
//     grilling.md and verify.md under one "### Batch N" header
//   - strikes every fact named by "(replaces Fn)"
//   - writes each @replies line, "Fn <text>" or "Qn <text>", into replies.md as
//     "REPLY Fn: ...", under an "ASKED Fn: ..." line with what the user asked.
//     Only the user reads replies.md; facts.md is for later sessions
//   - closes a question that a new one asks again: "Q9 <title> (replaces Q4)".
//     The old one keeps its answer, and its reply ends "Asked again as Q9."
//   - refuses a reply to an answered question that would stay open: the same
//     call must record a fact for it or ask it again
//   - hands back a fact whose correction got a reply but no new fact: the
//     correction becomes a seen comment, and the fact is unticked
//   - logs each @pm question to pm-questions.md as
//     "#<topic> Qn <title> [<recommendation>]", copied from its file
//   - for an @oos fact number, marks the fact "(out of scope)" and logs its
//     text; a question number logs its title; any other line is logged as is
//   - prints what it wrote, the status line, and under "To record:" what the
//     user wrote in the files that is not recorded yet: answers on open
//     questions, corrections on live facts, and comments not printed before.
//     A printed comment is marked "COMMENT Fn (seen):", so it prints once.
//     Only a call without sections prints comments: a call with sections can be
//     the model's last of a round, so a new comment waits for the next one.
//     Two kinds print on every call until the user fixes them: a correction
//     or comment naming a fact that isn't in facts.md ("F99 (not in
//     facts.md) ..."), and one in the wrong shape ("? unparsed: <line>").
//     A tick may be [x] or [X].
//     "How to record:" follows, with the rules for the kinds that came up.
//   - with PREP_COMMIT=1 set, commits the touched files if the topic folder is
//     in a git repo and the folder above it has no no-commit file
// Status line:
//   Open:            questions not closed and not waiting on PM
//   Waiting on PM:   questions logged in pm-questions.md
//   Unconfirmed:     live facts with neither a tick nor a correction
//   Next:            the numbers the next new fact, Q, G and V question take
// A question is closed once a fact ends in (Qn), (Gn) or (Vn), a later question
// replaces it, or it is logged in out-of-scope.md. A fact is live until it is struck or out of scope.
// out-of-scope.md lives in the topic folder. pm-questions.md and pm-inbox.md
// live in the folder above, shared by the topics in it. A pm-questions.md line gets " (answered)" once its question
// closes. PM-ANSWER lines in pm-inbox.md are filed as answers (see
// applyInbox); PM-UNCLEAR lines print once, for the user, and get " (seen)".
//
//   prep.js --peek <topic folder>
// prints exactly what a call with no input would, without reading stdin,
// marking comments seen, or writing anything. The editor extension uses it; a
// model never should, since a comment it peeks at would print again.
//
//   prep.js --drop-drafts <topic folder>
// drops the drafts and does nothing else. The command uses it when the model
// drafted facts but says it has more questions.
//
//   prep.js --reply <topic folder>
// takes the user's chat reply on stdin, writes it into the files as if they had
// typed it there, then goes on as a call with no input.
//
//   prep.js --format
// prints how to write such a reply.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const cp = require('child_process');

class Die extends Error {}
const die = (msg) => { throw new Die(msg); };

const NO_REC = 'No recommendation';
/** An answer that accepts the recommendation, and means nothing without one. */
const ACCEPT = /^(yes|y|ok|okay|sure|agreed?|sounds good)[.!]?$/i;
/** Answers the script acts on itself, so the model never has to. */
const PM_ANSWER = /^(pm|pm question)[.!]?$/i;
const OOS_ANSWER = /^(oos|out of scope)[.!]?$/i;

/** Why an earlier stage missed what a V question raises. */
const GAP_CAUSES = ['branch never opened', 'wrong fact', 'shallow read', 'code changed since'];
/** What @verify holds when there is nothing to ask. */
const CLEAN = /^[ \t]*no problems found\.?[ \t]*$/i;

const REPLACES = /\(replaces F([0-9]+)\)$/;

/** The question kinds, in the order they are listed. */
const KINDS = ['Q', 'G', 'V'];

const DRAFT = 'Draft fact: ';

const FORMAT = `Answer in chat, one item per line:
  F5 ok               tick F5; also F1-F9 ok, or F1, F4 ok
  F5 ok, <note>       tick F5 and comment on it
  F5 wrong: <text>    correct F5; F5 wrong alone asks for another look
  F5 note: <text>     comment on F5
  F5 oos              F5 is out of scope
  Q3 <answer>         answer Q3; Q3 yes takes the recommendation
  Q3 pm               Q3 goes to the PM
  Q3 oos              Q3 is out of scope
G and V questions work like Q. Lines that don't start with a number go to the model as they are.
`;

// ── Small helpers ────────────────────────────────────────────────────────────

const SPACE = /[ \t\n\v\f\r]/g;
const blank = (s) => s.replace(SPACE, '') === '';
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The text's lines; a final newline adds no empty line. */
function linesOf(text) {
  if (text === '') return [];
  const lines = text.split('\n');
  if (text.endsWith('\n')) lines.pop();
  return lines;
}

/** Text on one line without bold markers, to compare what the user wrote with what was offered. */
const plain = (s) => s.replace(/\*\*/g, '').replace(/\s+/g, ' ').trim();

/**
 * The option letter a recommendation starts with ("A", "A, ...", "A because
 * ..."), or null when unclear: "A server table", "A or B". The extension marks
 * the recommended option by the same rule.
 */
function recommendedLetter(rec) {
  const m = /^([A-Z])(?:[,.:;)]+(?=\s|$)|\s+(?=because\b|since\b|[-–—(])|$)(.*)$/.exec(plain(rec));
  if (!m) return null;
  const another = /^\W*(?:(?:or|and)\s+[A-Z]\b|[A-Z](?:[,.:;)]|\s+(?:or|and|because|since)\b|$))/;
  return another.test(m[2]) ? null : m[1];
}

// ── Files ────────────────────────────────────────────────────────────────────
// Every read and write goes through here. Reads drop "\r", so a file with
// CRLF line endings reads like one without, and every write is LF. Writes stay
// in memory until commitFiles(), which writes each file to a temp file and
// renames it over the old one: a file is never left half written.

const store = new Map(); // file -> text, for files this call has changed
const fromDisk = (file) => {
  try { return fs.readFileSync(file, 'utf8').replace(/\r/g, ''); } catch { return null; }
};
const read = (file) => (store.has(file) ? store.get(file) : (fromDisk(file) ?? ''));
const fileLines = (file) => linesOf(read(file));
const isFile = (file) => store.has(file) || (() => { try { return fs.statSync(file).isFile(); } catch { return false; } })();
const write = (file, text) => store.set(file, text);
const append = (file, text) => write(file, read(file) + text);
/** Rewrites each line of a file with fn. */
const rewrite = (file, fn) => write(file, read(file).split('\n').map(fn).join('\n'));

function commitFiles() {
  // Every temp file is written before any rename, so a failed write (disk
  // full, say) changes nothing, and only a crash between two renames can
  // leave the files out of step. With PREP_COMMIT=1, the last commit is the
  // recovery for that.
  const staged = [];
  try {
    for (const [file, text] of store) {
      if (fromDisk(file) === text) continue;
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = `${file}.${process.pid}.tmp`;
      staged.push([file, tmp]);
      fs.writeFileSync(tmp, text);
    }
  } catch (e) {
    for (const [, tmp] of staged) { try { fs.unlinkSync(tmp); } catch { /* never written */ } }
    throw e;
  }
  for (const [k, [file, tmp]] of staged.entries()) {
    // Windows refuses a rename while another program has the file open for a
    // moment (an editor reloading it); try again briefly.
    for (let i = 0; ; i++) {
      try { fs.renameSync(tmp, file); break; } catch (e) {
        if (i >= 20 || (e.code !== 'EPERM' && e.code !== 'EBUSY' && e.code !== 'EACCES')) {
          for (const [, t] of staged.slice(k)) { try { fs.unlinkSync(t); } catch { /* gone already */ } }
          throw e;
        }
        sleep(50);
      }
    }
  }
}

const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// ── Lock ─────────────────────────────────────────────────────────────────────
// One writer at a time per folder: this script and the editor extension both
// take <topic folder>/.lock before they read a file they will change. The PM
// files are shared, so a second lock, in the folder above, is taken only when
// they are about to change; always after the topic's own. A lock older than 30
// seconds belongs to a writer that died, and is taken over.

const LOCK_STALE_MS = 30000;

function lock(dir) {
  const file = path.join(dir, '.lock');
  const wait = Number(process.env.PREP_LOCK_WAIT_MS || 10000);
  const made = fs.mkdirSync(dir, { recursive: true });
  for (const start = Date.now(); ;) {
    try {
      fs.writeFileSync(file, `${process.pid}\n`, { flag: 'wx' });
      return () => {
        try { fs.unlinkSync(file); } catch { /* gone already */ }
        // A refused first call leaves no empty folder behind.
        if (made) { try { fs.rmdirSync(dir); } catch { /* it holds files now */ } }
      };
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
    }
    let age = 0;
    try { age = Date.now() - fs.statSync(file).mtimeMs; } catch { continue; }
    if (age > LOCK_STALE_MS) { try { fs.unlinkSync(file); } catch { /* someone else took it */ } continue; }
    if (Date.now() - start > wait) die(`another write to ${dir} is still running (${file}); try again`);
    sleep(50);
  }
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

const USAGE = 'usage: prep.js [--peek | --reply | --drop-drafts] <topic folder> < input, or prep.js --format';

const releases = []; // run on exit, error or not

function main(argv) {
  if (argv.length === 1 && argv[0] === '--format') { process.stdout.write(FORMAT); return; }
  const mode = ['--peek', '--reply', '--drop-drafts'].includes(argv[0]) ? argv[0].slice(2) : 'batch';
  if (mode !== 'batch') argv = argv.slice(1);
  const peek = mode === 'peek';
  if (argv.length !== 1 || argv[0].startsWith('--')) die(USAGE);
  const topicDir = path.resolve(argv[0]);
  const topic = path.basename(topicDir);
  const above = path.dirname(topicDir);
  if (!topic) die(`${argv[0]} can't be a topic folder`);
  // The folder above may be new too, but not the one above that: a mistyped
  // path is refused instead of created.
  const isDir = (d) => { try { return fs.statSync(d).isDirectory(); } catch { return false; } };
  if (!isDir(above) && !isDir(path.dirname(above))) die(`folder ${above} does not exist`);

  const factsFile = path.join(topicDir, 'facts.md');
  const oosFile = path.join(topicDir, 'out-of-scope.md');
  const repliesFile = path.join(topicDir, 'replies.md');
  const pmFile = path.join(above, 'pm-questions.md');
  const inboxFile = path.join(above, 'pm-inbox.md');
  const QFILES = { Q: 'questions.md', G: 'grilling.md', V: 'verify.md' };
  const qfile = (p) => path.join(topicDir, QFILES[p]);
  const anyTopicFile = () => isFile(factsFile) || KINDS.some((p) => isFile(qfile(p)));

  const touched = new Set();
  const marked = []; // what a call that only marks lines did, for its commit message
  const out = [];
  const print = (s) => out.push(s + '\n');

  // ── Read the sections ──────────────────────────────────────────────────────
  const sec = { facts: '', questions: '', grill: '', verify: '', drafts: '', replies: '', pm: '', oos: '' };
  let input = '';
  if (mode === 'drop-drafts') releases.push(lock(topicDir));
  else if (!peek) {
    try { input = fs.readFileSync(0, 'utf8').replace(/\r/g, ''); } catch (e) { if (e.code !== 'EOF' && e.code !== 'EAGAIN') throw e; }
    releases.push(lock(topicDir));
  }
  /** Locks the PM files, once. Read them again after this, not before. */
  let pmLocked = peek;
  const lockPm = () => {
    if (pmLocked) return;
    pmLocked = true;
    releases.push(lock(above));
  };
  if (mode === 'batch') {
    let section = '';
    for (const line of linesOf(input)) {
      if (/^@(facts|questions|grill|verify|drafts|replies|pm|oos)$/.test(line)) { section = line.slice(1); continue; }
      if (/^@\S*$/.test(line)) die(`unknown section ${line}; use @facts, @questions, @grill, @verify, @drafts, @replies, @pm, @oos`);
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
  /** This batch's questions of each kind, as text. */
  const asked = { Q: trim(sec.questions), G: trim(sec.grill), V: trim(sec.verify) };
  const anyAsked = () => KINDS.some((p) => asked[p]);
  /** Verify ran and had nothing to ask. */
  const clean = asked.V.split('\n').some((l) => CLEAN.test(l));
  if (clean) {
    if (asked.V.split('\n').some((l) => !blank(l) && !CLEAN.test(l))) die("@verify holds V questions or 'No problems found.', not both");
    asked.V = 'No problems found.';
  }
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
  /** The question's title and recommendation, from its file or this batch, or null. */
  const questionInfo = (p, n) => {
    const lines = [...fileLines(qfile(p)), ...asked[p].split('\n')];
    const i = lines.findIndex((l) => l.startsWith(`❓ **${p}${n}** - **`));
    if (i < 0) return null;
    const title = (/^❓ \*\*[QGV][0-9]+\*\* - \*\*(.*?)\*\*:/.exec(lines[i]) || [])[1] || '';
    let rec = '';
    for (let j = i + 1; j < lines.length; j++) {
      const l = lines[j];
      if (l.startsWith('❓ ') || /^---[ \t]*$/.test(l) || /^### /.test(l)) break;
      if (l.startsWith('➡️ ')) { rec = l.slice('➡️ '.length); break; }
    }
    return { title: title.replace(/ \(replaces [QGV][0-9]+\)$/, ''), rec };
  };
  /** In its file, or in this batch. */
  const exists = (p, n) => {
    const re = new RegExp(`^❓ \\*\\*${p}${n}\\*\\*`);
    return questionLine(p, n) !== '' || asked[p].split('\n').some((l) => re.test(l));
  };
  /** Is "#<topic> <p><n>" logged in the file? */
  const logged = (file, p, n) => {
    const re = new RegExp(`^#${escapeRe(topic)} ${p}${n}( |$)`);
    return fileLines(file).some((l) => re.test(l));
  };
  /** The question a heading line asks again, "Q4" for "... (replaces Q4)", or ''. */
  const asksAgain = (l) => {
    const title = (/^❓ \*\*[QGV][0-9]+\*\* - \*\*(.*?)\*\*:/.exec(l) || [])[1] || '';
    return (/\(replaces ([QGV][0-9]+)\)$/.exec(title) || [])[1] || '';
  };
  /** Answered by a fact, asked again as a later question, or out of scope. */
  const closed = (p, n) => {
    const re = new RegExp(`^- \\[[ xX]\\] [\\s\\S]*\\(${p}${n}\\)`);
    return fileLines(factsFile).some((l) => re.test(l)) || logged(oosFile, p, n)
      || KINDS.some((k) => fileLines(qfile(k)).some((l) => asksAgain(l) === `${p}${n}`));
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
    for (const l of fileLines(factsFile)) {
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
    const live = new Set(order.filter((id) => !dead.get(id)));
    const corrections = notes.filter((n) => n.kind === 'CORRECTION' && live.has(n.id));
    return { unconfirmed, record, comments, all: new Set(order), live, corrections };
  }

  // ── Draft facts ────────────────────────────────────────────────────────────

  /** The open questions, not those waiting on PM: { id, p, n, body, drafts, rec }, body and rec as plain text. */
  function openQuestions() {
    const out = [];
    for (const p of KINDS) {
      let q = null;
      let part = '';
      for (const l of fileLines(qfile(p))) {
        const m = /^❓ \*\*[QGV]([0-9]+)\*\*/.exec(l);
        if (m) {
          q = { id: `${p}${m[1]}`, p, n: m[1], body: '', drafts: [], rec: '' };
          part = 'body';
          if (!closed(p, q.n) && !logged(pmFile, p, q.n)) out.push(q);
        } else if (/^---[ \t]*$/.test(l) || /^### /.test(l)) q = null;
        else if (!q) continue;
        else if (l.startsWith(`ANSWER ${q.id}:`)) q = null;
        else if (l.startsWith('➡️ ')) { q.rec = l.slice('➡️ '.length); part = 'rec'; }
        else if (part === 'rec') q.rec += ` ${l}`;
        else if (l.startsWith(DRAFT)) q.drafts.push(l.slice(DRAFT.length).trim());
        else q.body += ` ${l}`;
      }
    }
    return out.map((q) => ({ ...q, body: plain(q.body), rec: plain(q.rec) }));
  }

  /** Removes every draft, with the empty line after it. */
  function dropDrafts() {
    for (const p of KINDS) {
      if (!fileLines(qfile(p)).some((l) => l.startsWith(DRAFT))) continue;
      const kept = [];
      let inBody = false;
      let dropped = false;
      for (const l of read(qfile(p)).split('\n')) {
        if (l.startsWith('❓ ')) inBody = true;
        else if (l.startsWith('➡️ ') || l.startsWith('ANSWER ')) inBody = false;
        if (inBody && l.startsWith(DRAFT)) { dropped = true; continue; }
        if (dropped && l === '') { dropped = false; continue; }
        dropped = false;
        kept.push(l);
      }
      if (kept.join('\n') === read(qfile(p))) continue;
      write(qfile(p), kept.join('\n'));
      touched.add(qfile(p));
    }
  }

  /** Does the answer take the recommendation, with nothing added? */
  function accepts(q, text) {
    const t = plain(text);
    if (ACCEPT.test(t) || t === q.rec) return true;
    const letter = recommendedLetter(q.rec);
    if (!letter) return false;
    // The letter alone, or as the panel fills it in: "A) <the option's text>".
    return t.replace(/[.)]$/, '') === letter || (t.startsWith(`${letter}) `) && ` ${q.body} `.includes(` ${t} `));
  }

  /**
   * The open questions, all of them drafted, split by whether the user has
   * accepted them yet. Null when drafts don't settle things: a question has
   * none, or the user wrote anything else.
   */
  function drafted() {
    const open = openQuestions();
    if (!open.length || open.some((q) => !q.drafts.length)) return null;
    if (scanFacts().record.length) return null;
    const given = new Map();
    for (const p of KINDS) {
      for (const b of answers(p)) {
        if (closed(p, b.n) || (logged(pmFile, p, b.n) && PM_ANSWER.test(b.text))) continue;
        given.set(b.id, b.rows.map((r) => r.replace(/^ANSWER: /, '')).join(' '));
      }
    }
    const ids = new Set(open.map((q) => q.id));
    for (const id of given.keys()) if (!ids.has(id)) return null; // the PM answered
    const accepted = open.filter((q) => given.has(q.id));
    if (accepted.some((q) => !accepts(q, given.get(q.id)))) return null;
    // A fact a draft replaces may be gone by now.
    const live = scanFacts().live;
    for (const q of open) for (const d of q.drafts) { const r = REPLACES.exec(d); if (r && !live.has(`F${r[1]}`)) return null; }
    return { open, accepted, left: open.filter((q) => !given.has(q.id)) };
  }

  /** Once every recommendation is accepted, turns the drafts into ticked facts. Returns what it did. */
  function applyDrafts() {
    const d = drafted();
    if (!d || d.left.length) return '';
    let n = highest(/\*\*F[0-9]+\*\*/g, factsFile);
    const first = n + 1;
    const lines = [];
    const old = [];
    for (const q of d.open) {
      for (const text of q.drafts) {
        n += 1;
        const rep = REPLACES.exec(text);
        if (rep) old.push([rep[1], n]);
        lines.push(`- [x] **F${n}** ${rep ? text.slice(0, rep.index).trim() : text} (${q.id})${rep ? ` ${rep[0]}` : ''}`);
      }
    }
    appendBatch(nextBatch(), factsFile, lines.join('\n'));
    for (const [o, by] of old) strike(o, by);
    dropDrafts();
    return `Every recommendation accepted: ${d.open.map((q) => q.id).join(', ')} recorded as ${span('F', first === n ? [n] : [first, n])}.${old.map(([o]) => ` Struck F${o}.`).join('')}`;
  }

  /** Writes the model's drafts under their questions. Checks them against what this call leaves open. */
  function addDrafts(text) {
    const open = openQuestions();
    const replaced = new Set();
    const known = new Set(fileLines(factsFile).filter((l) => /^- \[/.test(l)).map((l) => l.replace(/^- \[[ xX]\] (~~)?\*\*F[0-9]+\*\* /, '')));
    for (const line of text.split('\n')) {
      if (blank(line)) continue;
      const m = /^(?:- )?([QG][0-9]+) (.*\S)/.exec(line);
      if (!m) die(`an @drafts line is 'G3 <fact>', for a Q or G question, got: ${line}`);
      const q = open.find((x) => x.id === m[1]);
      if (!q) die(`@drafts names ${m[1]}, which is not an open question`);
      const fact = m[2].replace(new RegExp(`\\s*\\(${q.id}\\)`, 'g'), '');
      if (/\([QGV][0-9]+\)/.test(fact)) die(`the draft for ${q.id} cites another question; prep.js adds (${q.id}) itself: ${line}`);
      const rep = REPLACES.exec(fact);
      if ((rep ? fact.slice(0, rep.index) : fact).includes('(replaces')) die(`${q.id}: '(replaces Fn)' must end the line, once per draft, got: ${line}`);
      if (rep) {
        if (!scanFacts().live.has(`F${rep[1]}`)) die(`the draft for ${q.id} replaces F${rep[1]}, which is not a live fact`);
        if (replaced.has(rep[1])) die(`two drafts replace F${rep[1]}`);
        replaced.add(rep[1]);
      }
      if (known.has(fact)) die(`the draft for ${q.id} repeats an existing fact word for word: ${fact}`);
      q.drafts.push(fact);
    }
    const drop = 'or leave out @drafts';
    for (const q of open) {
      if (q.rec === NO_REC) die(`${q.id} has no recommendation to accept, so its answer needs you; leave out @drafts`);
      if (!q.drafts.length) die(`@drafts must cover every open question; add ${q.id}, ${drop}`);
      let here = false;
      write(qfile(q.p), read(qfile(q.p)).split('\n').flatMap((l) => {
        if (l.startsWith('❓ ')) here = l.startsWith(`❓ **${q.id}**`);
        if (!here || !l.startsWith('➡️ ')) return [l];
        here = false;
        return [...q.drafts.flatMap((d) => [`${DRAFT}${d}`, '']), l];
      }).join('\n'));
      touched.add(qfile(q.p));
    }
    if (!open.length) die('@drafts has no open question to draft for');
  }

  /**
   * Tells the model how to draft, once its questions are written. The skills
   * don't: reading this before asking made models ask less. Only for grilling:
   * fact-prep's model is cheap enough that the round this saves isn't worth it.
   */
  function offerDrafts() {
    const open = openQuestions();
    if (!open.length || open.some((q) => q.p === 'V' || q.rec === NO_REC)) return;
    print(`Would you have no more questions if the user accepted every recommendation? Then call once more, with the fact each one would become:
@drafts
${open.map((q) => `${q.id} <fact>`).join('\n')}
Write each as under @facts, but without a number or (${open[0].id}); it may end in (replaces Fn). Leave this out if more questions would follow, or if a recommendation is something still to be looked up.`);
  }

  // ── Writing facts ──────────────────────────────────────────────────────────

  function nextBatch() { return highest(/^### Batch [0-9]+$/g, factsFile, ...KINDS.map(qfile)) + 1; }

  function appendBatch(batch, file, content) {
    if (read(file) !== '') append(file, '\n');
    append(file, `### Batch ${batch}\n\n${content}\n`);
    touched.add(file);
  }

  /** Strikes fact F<old>, replaced by F<n>. */
  function strike(old, n) {
    const re = new RegExp(`^- (\\[[ xX]\\]) (\\*\\*F${old}\\*\\* [\\s\\S]*)$`);
    rewrite(factsFile, (l) => l.replace(re, `- $1 ~~$2~~ replaced by F${n}`));
    touched.add(factsFile);
  }

  /** The highest number a question file uses, 0 if none. */
  const highestQ = (p) => highest(new RegExp(`^❓ \\*\\*${p}[0-9]+\\*\\*`, 'g'), qfile(p));
  const nextIds = () => `Next: ${[`F${highest(/\*\*F[0-9]+\*\*/g, factsFile) + 1}`,
    ...KINDS.map((p) => `${p}${highestQ(p) + 1}`)].join(', ')}.`;

  /** Open questions, those waiting on PM, and unconfirmed facts; '' with no topic files. */
  function statusLine() {
    if (!anyTopicFile()) return '';
    const openParts = [];
    const pmParts = [];
    for (const p of KINDS) {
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
    let heading = '';
    const noRec = new Set();
    const flush = () => {
      if (id !== '') {
        buf.forEach((b, i) => {
          let line = i === 0 ? `ANSWER: ${b}` : b;
          if (i === 0 && buf.length === 1 && noRec.has(id) && ACCEPT.test(b)) line += ' (there was no recommendation to accept)';
          rows.push([i === 0 ? id : '', line]);
        });
      }
      id = '';
      buf = [];
    };
    const ansRe = new RegExp(`^ANSWER ${p}[0-9]+:`);
    for (const l of fileLines(qfile(p))) {
      if (l.startsWith('❓ ')) {
        flush(); inAns = false;
        heading = (/^❓ \*\*([QGV][0-9]+)\*\*/.exec(l) || [])[1] || '';
        continue;
      }
      if (l === `➡️ ${NO_REC}` && heading) { noRec.add(heading); continue; }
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

  /** The filled answers of one question file: { id, n, text (one line, or ''), rows }. */
  function answers(p) {
    const out = [];
    for (const [id, row] of answerBlocks(p)) {
      if (id) out.push({ id, n: id.slice(p.length), text: row.replace(/^ANSWER: /, ''), rows: [row] });
      else if (out.length) { const b = out[out.length - 1]; b.rows.push(row); b.text = ''; }
    }
    return out;
  }

  /** Adds "<KIND> Fn: <text>" after the last line of the fact's batch. */
  function addNote(id, kind, note) {
    const lines = read(factsFile).split('\n');
    const factRe = new RegExp(`^- \\[[ xX]\\] (~~)?\\*\\*${id}\\*\\* `);
    let end = lines.findIndex((l) => factRe.test(l));
    for (let i = end + 1; i < lines.length; i++) {
      if (lines[i].startsWith('### ')) break;
      if (lines[i].trim()) end = i;
    }
    lines.splice(end + 1, 0, `${kind} ${id}: ${note.replace(/\s+/g, ' ')}`);
    write(factsFile, lines.join('\n'));
  }

  /** The user's last comment on a fact that a model has seen, or ''. */
  function lastComment(id) {
    const pre = `COMMENT ${id} (seen):`;
    const found = fileLines(factsFile).filter((l) => l.startsWith(pre));
    return found.length ? found[found.length - 1].slice(pre.length).trim() : '';
  }

  /** What the corrections on a fact say, on one line, or ''. */
  function correctionOf(id) {
    const pre = `CORRECTION ${id}:`;
    return fileLines(factsFile).filter((l) => l.startsWith(pre)).map((l) => l.slice(pre.length).trim()).join(' ');
  }

  /** Hands a corrected fact back to the user: its corrections become seen comments, and it is unticked. */
  function reopenFact(id) {
    const pre = `CORRECTION ${id}:`;
    rewrite(factsFile, (l) => (l.startsWith(pre) ? `COMMENT ${id} (seen):${l.slice(pre.length)}`
      : l.startsWith(`- [x] **${id}** `) || l.startsWith(`- [X] **${id}** `) ? `- [ ]${l.slice(5)}` : l));
    touched.add(factsFile);
  }

  /** What the user answered, on one line. '' without an answer, for "pm", and for an answer that came from the PM. */
  function ownAnswer(p, n) {
    const b = answers(p).find((x) => x.n === n);
    const text = b ? b.rows.join(' ').replace(/^ANSWER: /, '').replace(/\s+/g, ' ').trim() : '';
    return PM_ANSWER.test(text) || / \(PM: .*\)$/.test(text) ? '' : text;
  }

  /** Marks a live fact "(out of scope)" and logs its text. */
  function factOutOfScope(n) {
    const prefix = new RegExp(`^- \\[[ xX]\\] \\*\\*F${n}\\*\\* `);
    const text = factLine(n).split('\n').map((l) => l.replace(prefix, '')).join('\n').replace(/\n+$/, '');
    rewrite(factsFile, (l) => (prefix.test(l) ? `${l} (out of scope)` : l));
    append(oosFile, `#${topic} F${n} ${text}\n`);
    touched.add(factsFile);
    touched.add(oosFile);
  }

  /** Logs a question's title in out-of-scope.md, which closes it. */
  function questionOutOfScope(p, n) {
    const title = questionLine(p, n).split('\n')
      .map((l) => l.replace(/^❓ \*\*[QGV][0-9]+\*\* - /, '').replace(/^\*\*([^*]+)\*\*[\s\S]*/, '$1'))
      .join('\n').replace(/\n+$/, '');
    append(oosFile, `#${topic} ${p}${n} ${title}\n`);
    touched.add(oosFile);
  }

  /**
   * This topic's lines of one kind in pm-inbox.md without the mark yet:
   *   <kind> <topic>/Q3 (<who>, <where>, <date>): "<text>"
   * as { i, raw, p, n, meta, text }, i being the line's index. A line in any
   * other shape has only i and raw.
   */
  function inboxLines(kind, mark) {
    const prefix = `${kind} ${topic}/`;
    const out = [];
    fileLines(inboxFile).forEach((raw, i) => {
      if (!raw.startsWith(prefix) || raw.endsWith(` ${mark}`)) return;
      const m = /^([QGV])([0-9]+) \((.*?)\):(.*)$/.exec(raw.slice(prefix.length));
      const text = m ? m[4].trim().replace(/^"(.*)"$/, '$1').trim() : '';
      out.push(text ? { i, raw, p: m[1], n: m[2], meta: m[3], text } : { i, raw });
    });
    return out;
  }

  /** Adds the mark to the inbox lines with these indexes. */
  function markInbox(items, mark) {
    if (!items.length) return;
    const at = new Set(items.map((x) => x.i));
    write(inboxFile, read(inboxFile).split('\n').map((l, i) => (at.has(i) ? `${l} ${mark}` : l)).join('\n'));
    touched.add(inboxFile);
  }

  /**
   * Files the PM's answers from pm-inbox.md, which another session
   * appends to and never edits. A PM-ANSWER line fills its question's ANSWER
   * line, if the question is waiting on PM and its answer is empty or "pm",
   * and gets " (used)" added. One that can't be filed stays, and is named on
   * every call until it's fixed. Returns what it did, as a sentence per item.
   */
  function applyInbox() {
    const done = [];
    const used = [];
    if (inboxLines('PM-ANSWER', '(used)').length) lockPm();
    for (const item of inboxLines('PM-ANSWER', '(used)')) {
      const { p, n, meta, text } = item;
      if (!p) { done.push(`PM answer not filed, wrong shape: ${item.raw}.`); continue; }
      const id = `${p}${n}`;
      const ans = new RegExp(`^ANSWER ${id}:[ \\t]*((pm|pm question)[.!]?)?[ \\t]*$`, 'i');
      let why = '';
      if (!questionInfo(p, n)) why = `${id} is not in ${path.basename(qfile(p))}`;
      else if (closed(p, n)) why = `${id} is already answered or out of scope`;
      else if (!logged(pmFile, p, n)) why = `${id} isn't waiting on PM`;
      else if (!fileLines(qfile(p)).some((x) => ans.test(x))) why = `${id} already has an answer`;
      if (why) { done.push(`PM answer to ${id} not filed: ${why}.`); continue; }
      rewrite(qfile(p), (x) => (ans.test(x) ? `ANSWER ${id}: ${text} (PM: ${meta})` : x));
      touched.add(qfile(p));
      used.push(item);
      done.push(`PM answer to ${id} filed.`);
    }
    markInbox(used, '(used)');
    return done.join(' ');
  }

  /** Prints the PM-UNCLEAR lines, for the user, and marks them seen. */
  function unclearReplies() {
    if (!inboxLines('PM-UNCLEAR', '(seen)').length) return false;
    lockPm();
    const unclear = inboxLines('PM-UNCLEAR', '(seen)');
    const lines = unclear.map((x) => (x.p ? `${x.p}${x.n} ${x.text} (PM: ${x.meta})` : x.raw));
    print(`PM reply unclear, for the user (ask the PM again, or answer it yourself):\n${lines.join('\n')}`);
    markInbox(unclear, '(seen)');
    marked.push('Unclear PM replies seen.');
    return true;
  }

  /** Adds " (answered)" to this topic's lines in pm-questions.md once their question closes. */
  function markPmAnswered() {
    if (!isFile(pmFile)) return;
    const re = new RegExp(`^#${escapeRe(topic)} ([QGV])([0-9]+)( |$)`);
    const due = (l) => {
      const m = re.exec(l);
      return !!m && !l.endsWith(' (answered)') && closed(m[1], m[2]);
    };
    if (!fileLines(pmFile).some(due)) return;
    lockPm();
    rewrite(pmFile, (l) => (due(l) ? `${l} (answered)` : l));
    touched.add(pmFile);
    marked.push('PM questions marked answered.');
  }

  /**
   * Acts on the answers that need no model: "pm" logs the question to
   * pm-questions.md, "oos" closes it, and "CORRECTION Fn: out of scope" marks
   * the fact. Returns what it did, as a sentence per item.
   */
  function applyKeywords() {
    const done = [];
    for (const p of KINDS) {
      for (const b of answers(p)) {
        if (closed(p, b.n)) continue;
        if (OOS_ANSWER.test(b.text)) {
          questionOutOfScope(p, b.n);
          done.push(`${b.id} out of scope.`);
        } else if (PM_ANSWER.test(b.text) && !logged(pmFile, p, b.n)) {
          const info = questionInfo(p, b.n);
          lockPm();
          append(pmFile, `#${topic} ${b.id} ${info.title} [${info.rec}]\n`);
          touched.add(pmFile);
          done.push(`${b.id} waiting on PM.`);
        }
      }
    }
    for (const c of scanFacts().corrections) {
      if (!OOS_ANSWER.test(c.text) || /\(out of scope\)$/.test(factLine(c.id.slice(1)))) continue;
      factOutOfScope(c.id.slice(1));
      done.push(`${c.id} out of scope.`);
    }
    // Accepting the rest was drafted on the assumption that these were accepted too.
    if (done.length) dropDrafts();
    return done.join(' ');
  }

  /**
   * Prints how to record what this call listed, naming only the kinds that
   * came up. Here rather than in the skills, so a model reads a rule when it
   * needs it. Not for --peek, which only programs read.
   */
  function howToRecord(lines, unclear, other) {
    if (peek) return;
    const any = (re) => lines.some((l) => re.test(l));
    const rules = [];
    if (any(/^[QGV][0-9]+ ANSWER: /)) {
      rules.push('ANSWER: a fact ending in its question, like "- F20 The cap is 5. (Q4)". If it also overrides a fact, end in both: (Q4) (replaces F12). If it makes another question pointless, add a fact saying why, ending in that question. If it puts the question off, like "defer" or "don\'t worry about this", add a fact naming what is open, like "- F20 What picking a row does is not decided yet. (Q4)". If it asks you something, or says the question isn\'t clear, answer that under @replies as "Q4 <answer>", one line, in plain words, never as a fact. Then add a fact for what it decides. If it decides nothing, ask again in the same call, as a new question that is clear by itself and has a title ending in the old number, like "Q9 Where does the list open? (replaces Q4)". Q4 is then closed, and the script tells the user its new number.');
    }
    if (any(/\(there was no recommendation to accept\)$/)) rules.push('(there was no recommendation to accept): ask again, as a new question with a title ending in (replaces Q4).');
    if (any(/^F[0-9]+ CORRECTION: /)) rules.push("CORRECTION: a new fact with what the user wrote, ending in (replaces F12). Don't look it up, unless it asks for another look; then cite what you found before that, (src: file:lines) (replaces F12). If it asks you something, answer that under @replies as 'F12 <answer>', one line, in plain words, never as a fact. Add a fact only for what it corrects; if it corrects nothing, add none, and F12 goes back to the user to confirm.");
    if (any(/^F[0-9]+ COMMENT: /)) {
      rules.push('COMMENT: if it asks something or wants a response, answer under @replies as "F12 <answer>", one line, in plain words, never as a fact. Add a fact only if the comment settles or reveals something the work depends on. Otherwise nothing.');
    }
    if (any(/^F[0-9]+ \(not in facts\.md\)|^\? unparsed:/)) rules.push('(not in facts.md) or ? unparsed: record it if the meaning is plain, otherwise ask the user.');
    if (other) rules.push('Not items: something ruled out goes under @oos in a few words; a question sent to the PM goes under @pm as its number alone. Act on the rest if its meaning is plain, otherwise ask the user.');
    if (unclear) rules.push('PM reply unclear: show it to the user as printed; they decide whether to ask the PM again or answer it themselves.');
    if (rules.length) print(`How to record:\n${rules.map((r) => `- ${r}`).join('\n')}`);
  }

  /**
   * Prints "To record:", then marks the comments it printed as seen. Without
   * listComments, new comments are neither printed nor marked.
   */
  function pending(other = '', listComments = true) {
    const scan = scanFacts();
    // Facts first: a correction can change what an answer rests on.
    const lines = scan.record.filter((l) => listComments || !/^F[0-9]+ COMMENT: /.test(l));
    // Accepted, but another drafted question is still unanswered: nothing for the model yet.
    const part = drafted();
    const held = new Set(part && part.left.length ? part.accepted.map((q) => q.id) : []);
    if (held.size) print(`Accepted so far: ${[...held].join(', ')}. Recorded without a model once you accept ${part.left.map((q) => q.id).join(', ')} too.`);
    for (const p of KINDS) {
      if (!isFile(qfile(p))) continue;
      for (const b of answers(p)) {
        if (closed(p, b.n) || held.has(b.id)) continue;
        // "pm" itself is recorded once logged; the PM's answer, written over it later, is not.
        if (logged(pmFile, p, b.n) && PM_ANSWER.test(b.text)) continue;
        lines.push(`${b.id} ${b.rows[0]}`, ...b.rows.slice(1).map((r) => `  ${r}`));
      }
    }
    if (lines.length) print(`To record:\n${lines.join('\n')}`);
    const unclear = unclearReplies();
    if (other) print(other);
    howToRecord(lines, unclear, other);

    if (peek) return;
    // The model takes over from here, or will once it sees a waiting comment.
    if (lines.length || scan.comments.length) dropDrafts();
    if (!listComments) return;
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
    marked.push('Comments seen.');
  }

  /**
   * With PREP_COMMIT=1, commits the files this call wrote, and only those, if
   * the topic folder is in a git repo. A no-commit file in the folder above
   * turns it off for the topics in it. Every message starts "prep: ", so these commits are easy
   * to spot, squash or drop.
   */
  function commit(message) {
    if (touched.size === 0) return;
    if (process.env.PREP_COMMIT !== '1') return;
    if (isFile(path.join(above, 'no-commit'))) return;
    const inside = cp.spawnSync('git', ['-C', topicDir, 'rev-parse', '--is-inside-work-tree'], { stdio: 'ignore' });
    if (inside.error || inside.status !== 0) return;
    const files = [...touched].sort();
    // autocrlf off: the files stay LF in the repo, and Git for Windows stops
    // warning about line endings on every call.
    const git = (...args) => cp.spawnSync('git', ['-C', topicDir, '-c', 'core.autocrlf=false', ...args],
      { stdio: ['ignore', 'inherit', 'inherit'] });
    const add = git('add', '--', ...files);
    const ok = !add.error && add.status === 0
      && ((c) => !c.error && c.status === 0)(git('commit', '-q', '-m', `prep: ${message}`, '--', ...files));
    if (!ok) process.stderr.write('prep.js: written, but the git commit failed\n');
  }

  // --peek does all a status call does, in memory, and writes none of it.
  const finish = () => { if (!peek) { markPmAnswered(); commitFiles(); } process.stdout.write(out.join('')); };

  // ── Reply ──────────────────────────────────────────────────────────────────
  // The user's chat reply, written into the files as if they had typed it
  // there; then the call goes on as a status call, so "To record:" lists it.
  if (mode === 'drop-drafts') {
    dropDrafts();
    finish();
    return commit(`#${topic} Drafts dropped.`);
  }
  let replyNote = '';
  if (mode === 'reply') {
    if (!anyTopicFile()) die(`nothing for ${topic} yet; a reply needs facts or questions to answer`);
    replyNote = applyReply(input);
  }
  // Only a call without input records accepted drafts: a model that is writing has
  // taken over, and so has one that must handle the rest of a chat reply.
  const empty = Object.values(sec).every(blank);
  const keywordNote = [applyInbox(), applyKeywords(), empty && !replyNote.includes('\n') ? applyDrafts() : ''].filter(Boolean).join(' ');

  // ── Status only ────────────────────────────────────────────────────────────
  if (peek) {
    if (keywordNote) print(keywordNote);
    const s = statusLine();
    if (s) print(s);
    pending();
    return finish();
  }
  if (empty) {
    if (!anyTopicFile()) die(`nothing for ${topic} yet, and nothing to write. A new topic starts at F1, Q1, G1, V1`);
    const did = [replyNote.split('\n')[0], keywordNote].filter(Boolean).join(' ');
    if (did) print(did);
    const s = statusLine();
    if (s) print(s);
    pending(replyNote.split('\n').slice(1).join('\n'));
    finish();
    return commit(`#${topic} ${did || marked.join(' ')}`);
  }

  /**
   * Writes the reply's item lines into the files. Returns a summary line, then
   * any lines that weren't items. Checks every item first; one bad item and
   * nothing is written.
   */
  function applyReply(text) {
    const facts0 = scanFacts();
    const errors = [];
    const ticks = [];
    const notes = []; // [id, kind, text]
    const given = []; // [p, n, text]
    const other = [];
    const filled = new Set();
    // An answer of "pm" may be replaced: that is the PM's answer arriving.
    for (const p of KINDS) for (const b of answers(p)) if (!PM_ANSWER.test(b.text)) filled.add(b.id);
    for (const raw of linesOf(text)) {
      const line = raw.trim();
      if (line === '') continue;
      if (!/^[FQGV][0-9]/.test(line)) { other.push(raw); continue; }
      const head = /^([FQGV])[0-9]+(?:\s*[-–,]\s*[FQGV]?[0-9]+)*/.exec(line);
      let rest = line.slice(head[0].length);
      if (rest !== '' && !/^[\s:]/.test(rest)) { errors.push(`can't tell where the numbers end: ${line}`); continue; }
      rest = rest.replace(/^\s*:?\s*/, '');
      const p = head[1];
      const ids = [];
      let bad = false;
      for (const t of head[0].matchAll(/([-–,])?\s*([FQGV])?([0-9]+)/g)) {
        if (t[2] && t[2] !== p) bad = true;
        const n = Number(t[3]);
        if (/[-–]/.test(t[1] || '') && ids.length) {
          for (let k = ids[ids.length - 1] + 1; k <= n; k++) ids.push(k);
        } else ids.push(n);
      }
      if (bad) { errors.push(`one line names one kind, F, Q, G or V: ${line}`); continue; }
      if (p === 'F') {
        const m = /^(ok|okay|yes|y|agreed?|confirmed?|✓|wrong|no|fix|correction|note|comment|oos|out of scope)\b[\s,:.]*([\s\S]*)$/i.exec(rest);
        if (!m) { errors.push(`start a fact line with ok, wrong, note or oos: ${line}`); continue; }
        const word = m[1].toLowerCase();
        const more = m[2].trim();
        for (const n of ids) {
          const id = `F${n}`;
          const live = facts0.live.has(id);
          if (!facts0.all.has(id)) { errors.push(`${id} is not in facts.md: ${line}`); continue; }
          if (!live) { errors.push(`${id} is struck or out of scope: ${line}`); continue; }
          if (/^(ok|okay|yes|y|agreed?|confirmed?|✓)$/.test(word)) {
            ticks.push(n);
            if (more) notes.push([id, 'COMMENT', more]);
          } else if (/^(note|comment)$/.test(word)) {
            if (!more) { errors.push(`${id} note needs its text: ${line}`); continue; }
            notes.push([id, 'COMMENT', more]);
          } else if (/^(oos|out of scope)$/.test(word)) {
            notes.push([id, 'CORRECTION', 'out of scope']);
          } else {
            notes.push([id, 'CORRECTION', more || 'wrong; look again']);
          }
        }
        continue;
      }
      if (!rest) { errors.push(`give the answer after the number: ${line}`); continue; }
      for (const n of ids) {
        const id = `${p}${n}`;
        if (!questionInfo(p, n)) errors.push(`${id} is not in ${path.basename(qfile(p))}: ${line}`);
        else if (closed(p, n)) errors.push(`${id} is already answered or out of scope: ${line}`);
        else if (filled.has(id)) errors.push(`${id} already has an answer in ${path.basename(qfile(p))}; change it there: ${line}`);
        else if (given.some((a) => a[0] + a[1] === id)) errors.push(`${id} is answered twice: ${line}`);
        else given.push([p, n, rest]);
      }
    }
    if (errors.length) die(`nothing written; fix these and send the reply again:\n${errors.join('\n')}\n\n${FORMAT}Show the user this message and wait for their corrected reply.`);

    for (const n of ticks) rewrite(factsFile, (l) => l.replace(new RegExp(`^- \\[ \\] (\\*\\*F${n}\\*\\* )`), '- [x] $1'));
    for (const [id, kind, note] of notes) addNote(id, kind, note);
    for (const [p, n, answer] of given) {
      const re = new RegExp(`^ANSWER ${p}${n}:[ \\t]*((pm|pm question)[.!]?)?[ \\t]*$`, 'i');
      rewrite(qfile(p), (l) => (re.test(l) ? `ANSWER ${p}${n}: ${answer}` : l));
      touched.add(qfile(p));
    }
    if (ticks.length || notes.length) touched.add(factsFile);

    const parts = [];
    if (ticks.length) parts.push(`ticked ${ranges('F', [...new Set(ticks)].sort(numeric))}`);
    const named = (kind) => notes.filter((x) => x[1] === kind).map((x) => x[0]);
    if (named('CORRECTION').length) parts.push(`corrections on ${named('CORRECTION').join(', ')}`);
    if (named('COMMENT').length) parts.push(`comments on ${named('COMMENT').join(', ')}`);
    if (given.length) parts.push(`answers to ${given.map((a) => a[0] + a[1]).join(', ')}`);
    let note = `Reply: ${parts.length ? parts.join('; ') : 'nothing to write'}.`;
    if (other.length) note += `\nNot items, for you to handle:\n${other.join('\n')}`;
    return note;
  }

  // ── Check ──────────────────────────────────────────────────────────────────
  if (`${facts}\n${KINDS.map((p) => asked[p]).join('\n')}`.split('\n').some((l) => /^### Batch/.test(l))) {
    die("leave out '### Batch' headers; prep.js writes them");
  }
  const newFacts = [];
  const replaces = [];
  /** @type {Record<string, number[]>} */
  const newQs = { Q: [], G: [], V: [] };
  const oosFacts = [];
  const oosQs = [];

  // Check the model's numbers, box the new facts and format the questions.
  if (facts) {
    let n = highest(/\*\*F[0-9]+\*\*/g, factsFile);
    const boxed = [];
    for (const line of facts.split('\n')) {
      if (line === '') continue;
      if (/^- \[[ xX]\]/.test(line)) die(`leave out the checkbox; prep.js adds it: ${line}`);
      const m = /^(?:- )?F([0-9]+) ([\s\S]+)/.exec(line); // the dash is often forgotten
      if (!m) die(`a fact line must look like '- F${n + 1} <fact>', got: ${line}`);
      if (m[1] !== String(n + 1)) die(`facts must continue from F${n + 1}, got F${m[1]}`);
      n += 1;
      boxed.push(`- [ ] **F${n}** ${m[2]}`);
    }
    facts = boxed.join('\n');
  }
  const SECTIONS = { Q: 'questions', G: 'grill', V: 'verify' };
  const withQs = KINDS.filter((p) => asked[p] && !(p === 'V' && clean));
  for (const p of withQs) asked[p] = render(p, SECTIONS[p], highestQ(p) + 1, asked[p]);

  /** Refuses a fact citing a file or line that isn't there. Sources in any other form are left alone. */
  const checkSources = (n, text) => {
    for (const [, list] of text.matchAll(/\(src: ([^()]*)\)/g)) {
      for (const source of list.split(/[,;]/)) {
        const m = /^((?:[A-Za-z]:)?[^\s:]*[./\\][^\s:]*):([0-9]+)(?:-([0-9]+))?$/.exec(source.replace(/`/g, '').trim());
        if (!m) continue;
        const file = path.resolve(m[1].replace(/^~(?=[/\\])/, os.homedir()));
        if (!isFile(file)) die(`F${n} cites ${m[1]}, which is not a file; give its path from ${process.cwd()}`);
        const count = linesOf(read(file)).length;
        const from = Number(m[2]);
        const to = Number(m[3] || m[2]);
        if (from < 1 || to < from || to > count) die(`F${n} cites ${m[1]}:${m[2]}${m[3] ? `-${m[3]}` : ''}, but the file has ${count} lines; cite the lines that show the fact`);
      }
    }
  };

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
      const cite = /\(([QGV])([0-9]+)\)/.exec(text);
      if (cite && !exists(cite[1], cite[2])) {
        die(`F${n} answers ${cite[1]}${cite[2]}, which is not in ${path.basename(qfile(cite[1]))}`);
      }
      if (seenFacts.has(text)) die(`F${n} repeats an existing fact word for word: ${text}`);
      seenFacts.add(text);
      checkSources(n, text);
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

  /** Questions this batch asks again: old number -> new one. @type {Map<string, string>} */
  const again = new Map();
  const checkNew = (p, secName, input, ids) => {
    let next = highestQ(p) + 1;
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
      const old = asksAgain(line);
      if (!old) {
        if (/^[^:]*\(replaces/.test(line)) die(`${p}${n}: '(replaces Q4)' must end the title and name one question, got: ${line}`);
        continue;
      }
      if (questionLine(old[0], old.slice(1)) === '') die(`${p}${n} replaces ${old}, which is not in ${path.basename(qfile(old[0]))}`);
      if (closed(old[0], old.slice(1))) die(`${p}${n} replaces ${old}, which is already closed`);
      if (again.has(old)) die(`${old} is replaced twice`);
      again.set(old, `${p}${n}`);
    }
    if (ids.length === 0) die(`@${secName} holds no '❓ **${p}<n>**' question`);
  };
  for (const p of withQs) checkNew(p, SECTIONS[p], asked[p], newQs[p]);

  // @pm takes numbers alone; the title and recommendation come from the file.
  const pmLines = [];
  for (const line of pm.split('\n')) {
    if (blank(line)) continue;
    const m = /^([QGV])([0-9]+)$/.exec(line.trim());
    if (!m) die(`an @pm line is a question's number alone, like Q3; prep.js copies its title and recommendation, got: ${line}`);
    const [, p, q] = m;
    const info = questionInfo(p, q);
    if (!info) die(`@pm names ${p}${q}, which is not in ${path.basename(qfile(p))}`);
    if (closed(p, q)) die(`${p}${q} is already answered or out of scope; it can't wait on PM`);
    if (logged(pmFile, p, q) || pmLines.some((x) => x.id === `${p}${q}`)) die(`${p}${q} is already waiting on PM`);
    pmLines.push({ id: `${p}${q}`, text: `${p}${q} ${info.title} [${info.rec}]` });
  }

  for (const line of oos.split('\n')) {
    if (/^[ \t\n\v\f\r]*[FQGV][0-9]+/.test(line) && !/^[FQGV][0-9]+$/.test(line)) {
      die(`an @oos fact or question is its number alone, like F15 or Q5, got: ${line}`);
    }
    let m = /^([QGV])([0-9]+)$/.exec(line);
    if (m) {
      const [, p, q] = m;
      if (questionLine(p, q) === '') die(`@oos names ${p}${q}, which is not in ${path.basename(qfile(p))}`);
      if (logged(oosFile, p, q)) die(`${p}${q} is already out of scope`);
      if (oosQs.includes(`${p}${q}`)) die(`@oos names ${p}${q} twice`);
      if (pmLines.some((x) => x.id === `${p}${q}`)) die(`${p}${q} is in both @pm and @oos; pick one`);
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
    if (replaces.some(([old]) => old === n)) die(`F${n} is replaced in this batch; put its replacement in @oos instead`);
    if (oosFacts.includes(n)) die(`@oos names F${n} twice`);
    oosFacts.push(n);
  }

  const replies = [];
  for (const line of sec.replies.split('\n')) {
    if (blank(line)) continue;
    const m = /^(?:- )?([FQGV][0-9]+) (.*\S)/.exec(line);
    if (!m) die(`an @replies line is 'F3 <answer>' or 'Q3 <answer>', got: ${line}`);
    const [p, n] = [m[1][0], m[1].slice(1)];
    if (p === 'F' && factLine(n) === '') die(`@replies names ${m[1]}, which is not in facts.md`);
    if (p !== 'F' && questionLine(p, n) === '') die(`@replies names ${m[1]}, which is not in ${path.basename(qfile(p))}`);
    if (p !== 'F' && ownAnswer(p, n) && !closed(p, n) && !facts.includes(`(${m[1]})`) && !again.has(m[1])
        && !oosQs.includes(m[1]) && !pmLines.some((x) => x.id === m[1])) {
      die(`@replies answers ${m[1]}, but nothing in this call closes it. Add a fact ending in (${m[1]}) for what the user decided, or ask it again as a new question with a title ending in (replaces ${m[1]})`);
    }
    replies.push([m[1], m[2]]);
  }

  // ── Write ──────────────────────────────────────────────────────────────────
  let batch = 0;
  let oosText = false;

  dropDrafts();
  if (facts || anyAsked()) {
    batch = nextBatch();
    if (facts) appendBatch(batch, factsFile, facts);
    for (const p of KINDS) if (asked[p]) appendBatch(batch, qfile(p), asked[p]);
  }

  for (const [old, n] of replaces) strike(old, n);

  if (pmLines.length) lockPm();
  for (const { text } of pmLines) {
    append(pmFile, `#${topic} ${text}\n`);
    touched.add(pmFile);
  }

  for (const line of oos.split('\n')) {
    if (blank(line)) continue;
    let m;
    if ((m = /^F([0-9]+)$/.exec(line))) {
      factOutOfScope(m[1]);
    } else if ((m = /^([QGV])([0-9]+)$/.exec(line))) {
      questionOutOfScope(m[1], m[2]);
    } else {
      append(oosFile, `#${topic} ${line}\n`);
      oosText = true;
    }
    touched.add(oosFile);
  }

  // After the facts, which decide whether a corrected fact is still live.
  const reopened = [];
  for (const id of new Set(replies.map(([x]) => x))) {
    const [p, n] = [id[0], id.slice(1)];
    let said = '';
    if (p === 'F') {
      said = lastComment(id);
      const live = scanFacts().live.has(id);
      const wrong = live || replaces.some(([old]) => old === n) ? correctionOf(id) : '';
      // A comment without a reply comes first, so a correction is never dropped for it.
      if (wrong && (!said || fileLines(repliesFile).includes(`ASKED ${id}: ${said}`))) {
        said = wrong;
        if (live) { reopenFact(id); reopened.push(id); }
      }
    } else said = ownAnswer(p, n);
    const lines = [...(said ? [`ASKED ${id}: ${said}`] : []),
      ...replies.filter(([x]) => x === id).map(([, text]) => `REPLY ${id}: ${text}`)];
    if (again.has(id)) lines[lines.length - 1] += ` Asked again as ${again.get(id)}.`;
    append(repliesFile, `${read(repliesFile) === '' ? '' : '\n'}${lines.join('\n')}\n`);
    touched.add(repliesFile);
  }
  if (!blank(sec.drafts)) addDrafts(sec.drafts);

  // ── Report and commit ──────────────────────────────────────────────────────
  const parts = [span('F', newFacts), ...KINDS.map((p) => span(p, newQs[p]))].filter(Boolean);
  let summary = '';
  if (parts.length) summary = `Batch ${batch}: ${parts.join(', ')} appended.`;
  if (clean) summary += ' No problems found, noted in verify.md.';
  for (const [old] of replaces) summary += ` Struck F${old}.`;
  if (replies.length) summary += ` Replied on ${[...new Set(replies.map(([id]) => id))].join(', ')}.`;
  for (const [old, id] of again) summary += ` ${old} asked again as ${id}.`;
  if (reopened.length) summary += ` ${reopened.join(', ')} back to confirm.`;
  for (const n of oosFacts) summary += ` F${n} out of scope.`;
  for (const x of oosQs) summary += ` ${x} out of scope.`;
  for (const { id } of pmLines) summary += ` ${id} waiting on PM.`;
  if (oosText) summary += ' out-of-scope.md appended.';
  if (!blank(sec.drafts)) summary += ' Drafts saved.';
  summary = [keywordNote, summary.trim()].filter(Boolean).join(' ');
  const written = summary;
  const status = statusLine();
  if (status) summary += ` ${status}`;
  print(summary);
  pending('', false);
  if (asked.G && blank(sec.drafts)) offerDrafts();
  finish();
  commit(`#${topic} ${written}`);
}

/** Plain questions -> numbered markdown, starting at <p><num>. */
function render(p, secName, num, input) {
  const out = [];
  let count = 0;
  let id = '';
  let title = '';
  let body = [];
  let rec = '';
  let cause = '';
  let inRec = false;
  const optRe = /^[A-Z]\) /;
  const flush = () => {
    if (id === '') return;
    if (rec === '') die(`${id} has no '-> <recommendation>' line`);
    if (p === 'V' && !cause) die(`${id} has no 'Gap cause: <cause>' line before its '->' line; use one of: ${GAP_CAUSES.join(', ')}`);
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
    if (cause) out.push(`\nGap cause: ${cause}\n`);
    out.push(`\n➡️ ${rec}\n\nANSWER ${id}:\n`);
    id = '';
  };
  const headRe = new RegExp(`^${p}([0-9]+) `);
  for (const line of input.split('\n')) {
    if (/^[ \t]*$/.test(line)) continue;
    if (line.startsWith(DRAFT)) die(`draft facts go under @drafts, like '${id || `${p}${num}`} <fact>': ${line}`);
    if (line.includes('❓') || line.includes('➡️') || /^ANSWER /.test(line)) {
      die(`write questions plain; prep.js adds the formatting: ${line}`);
    }
    const h = headRe.exec(line);
    if (h) {
      if (h[1] !== String(num)) die(`questions must continue from ${p}${num}, got ${p}${h[1]}`);
      flush();
      id = `${p}${num++}`;
      title = line.slice(id.length + 1);
      body = [];
      rec = '';
      cause = '';
      inRec = false;
      continue;
    }
    if (line.startsWith(`${p} `)) die(`number each question; the next is ${p}${num}: ${line}`);
    if (/^[QGV][0-9]* /.test(line)) die(`@${secName} takes ${p} questions, got: ${line}`);
    if (id === '') die(`text before the first question in @${secName}: ${line}`);
    if (line.startsWith('->')) {
      if (rec !== '') die(`${id} has more than one -> line`);
      rec = line.replace(/^->[ \t]*/, '');
      if (/^none\.?$/i.test(rec)) rec = NO_REC;
      inRec = true;
      continue;
    }
    const why = p === 'V' ? /^Gap cause:\s*(.*?)\.?\s*$/i.exec(line) : null;
    if (why) {
      if (inRec) die(`${id}: put the 'Gap cause:' line before the '->' line`);
      if (cause) die(`${id} has more than one 'Gap cause:' line`);
      cause = why[1].toLowerCase();
      if (!GAP_CAUSES.includes(cause)) die(`${id} has an unknown gap cause '${why[1]}'; use one of: ${GAP_CAUSES.join(', ')}`);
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
  process.stderr.write(`prep.js: ${e.message}\n`);
  process.exitCode = 1;
} finally {
  for (const release of releases) release();
}
