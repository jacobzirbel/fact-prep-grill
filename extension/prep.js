// @ts-check
// Reading and writing one topic's files.
//
// Which items are open comes from `prep.js --peek`, never from this file: the
// script is the one place that decides what is open, unconfirmed or still to
// record. This file only parses the files to show an item, and makes the
// user's edits: tick a box, fill an ANSWER line, add a CORRECTION or COMMENT.
const vscode = require('vscode');
const cp = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

/**
 * @typedef {{ kind: string, text: string, seen: boolean }} Note
 * @typedef {{ id: string, text: string, line: number, batch: number, ticked: boolean,
 *             dead: boolean, notes: Note[] }} Fact
 * @typedef {{ id: string, title: string, body: string[], rec: string[], batch: number,
 *             cause: string, drafts: string[], answer: string[], answerLine: number, answerEnd: number, file: string }} Question
 * @typedef {{ letter: string, text: string, recommended: boolean }} Option
 * @typedef {{ id: string, asked: string, text: string[], read: boolean, lines: string[] }} Reply
 * @typedef {{ ok: true, status: string, open: string[], pm: string[],
 *             unconfirmed: string[], toRecord: string[] }} PeekOk
 * @typedef {{ ok: false, error: string }} PeekFail
 * @typedef {{ dir: string, facts: Map<string, Fact>, questions: Map<string, Question>,
 *             replies: Reply[], peek: PeekOk | PeekFail }} Topic
 */

/** The files that make a folder a topic. */
const TOPIC_FILES = ['facts.md', 'grilling.md', 'verify.md'];

/** The folder holding this file, if it is a topic; else null. */
function topicOf(file) {
  const dir = path.dirname(file);
  return TOPIC_FILES.some((name) => fs.existsSync(path.join(dir, name))) ? dir : null;
}

/** Text of a file on disk: what prep.js --peek sees too. */
function readLines(file) {
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split(/\r?\n/) : [];
}

const FACT_RE = /^- \[([ xX])\] (~~)?\*\*(F\d+)\*\* (.*)$/;
const NOTE_RE = /^(CORRECTION|COMMENT) (F\d+)( \(seen\))?:\s?(.*)$/;
const BATCH_RE = /^### Batch (\d+)\s*$/;

/**
 * Every fact, struck and out-of-scope ones marked dead, each with the
 * CORRECTION and COMMENT lines that name it.
 * @returns {Map<string, Fact>}
 */
function parseFacts(lines) {
  /** @type {Map<string, Fact>} */
  const facts = new Map();
  const notes = [];
  let batch = 0;
  lines.forEach((l, i) => {
    const b = BATCH_RE.exec(l);
    if (b) { batch = Number(b[1]); return; }
    const m = FACT_RE.exec(l);
    if (m) {
      facts.set(m[3], { id: m[3], text: m[4], line: i, batch, ticked: m[1] !== ' ',
                        dead: !!m[2] || /\(out of scope\)$/.test(m[4]), notes: [] });
      return;
    }
    const n = NOTE_RE.exec(l);
    if (n) notes.push(n);
  });
  for (const n of notes) facts.get(n[2])?.notes.push({ kind: n[1], text: n[4], seen: !!n[3] });
  return facts;
}

const REPLY_RE = /^REPLY ([FQGV]\d+)( \(read\))?: (.*)$/;

/**
 * What replies.md says, oldest first. prep.js writes one block per item: an
 * ASKED line with what the user asked, if anything, then the REPLY lines. The
 * panel marks a reply the user has read as "REPLY Q4 (read): ...".
 * @returns {Reply[]}
 */
function parseReplies(lines) {
  /** @type {Reply[]} */
  const replies = [];
  let asked = null;
  /** @type {Reply | null} */
  let last = null;
  for (const l of lines) {
    const a = /^ASKED ([FQGV]\d+): (.*)$/.exec(l);
    if (a) { asked = { id: a[1], text: a[2] }; last = null; continue; }
    const m = REPLY_RE.exec(l);
    if (!m) { asked = last = null; continue; }
    const read = !!m[2];
    if (last && last.id === m[1] && last.read === read) { last.text.push(m[3]); last.lines.push(l); continue; }
    last = { id: m[1], asked: asked && asked.id === m[1] ? asked.text : '', text: [m[3]], read, lines: [l] };
    replies.push(last);
  }
  return replies;
}

const QUESTION_RE = /^❓ \*\*([QGV]\d+)\*\* - \*\*(.*?)\*\*:\s?(.*)$/;

/** @returns {Map<string, Question>} */
function parseQuestions(lines, file) {
  const qs = new Map();
  /** @type {Question | null} */
  let q = null;
  let part = 'body';
  let batch = 0;
  lines.forEach((l, i) => {
    const b = BATCH_RE.exec(l);
    if (b) { batch = Number(b[1]); q = null; return; }
    const head = QUESTION_RE.exec(l);
    if (head) {
      q = { id: head[1], title: head[2], body: head[3] ? [head[3]] : [], rec: [], batch, cause: '', drafts: [],
            answer: [], answerLine: -1, answerEnd: -1, file };
      qs.set(q.id, q);
      part = 'body';
      return;
    }
    if (!q) return;
    if (/^---\s*$/.test(l) || /^### /.test(l)) { q = null; return; }
    const ans = l.startsWith(`ANSWER ${q.id}:`) ? l.slice(`ANSWER ${q.id}:`.length).trim() : null;
    if (ans !== null) {
      q.answerLine = q.answerEnd = i;
      if (ans) q.answer.push(ans);
      part = 'answer';
      return;
    }
    if (part === 'answer') {
      if (l.trim()) { q.answer.push(l); q.answerEnd = i; }
      return;
    }
    if (l.startsWith('➡️')) { q.rec.push(l.replace(/^➡️\s*/, '')); part = 'rec'; return; }
    const why = q.id[0] === 'V' && part === 'body' ? /^Gap cause: (.*)$/.exec(l) : null;
    if (why) { q.cause = why[1]; return; }
    if (part === 'body' && l.startsWith('Draft fact: ')) { q.drafts.push(l.slice('Draft fact: '.length)); return; }
    if (part === 'rec') q.rec.push(l);
    else q.body.push(l);
  });
  for (const x of qs.values()) {
    while (x.body.length && !x.body[x.body.length - 1].trim()) x.body.pop();
    while (x.body.length && !x.body[0].trim()) x.body.shift();
    while (x.rec.length && !x.rec[x.rec.length - 1].trim()) x.rec.pop();
  }
  return qs;
}

/** "- **A)** text" as prep.js writes it, or a hand-written "A) text". */
const OPTION_RE = /^(?:- )?(?:\*\*)?([A-Z])\)(?:\*\*)?\s+(.*)$/;

/**
 * The question's lettered options as plain text, a wrapped one joined to one
 * line. prep.js puts a blank line before a wrapped line, so everything up to
 * the next option belongs to this one. After the last option, a new paragraph
 * could also be a closing remark: it counts only if indented or if it starts
 * in lower case.
 * @returns {Option[]}
 */
function optionsOf(q) {
  /** @type {{ letter: string, lines: string[] }[]} */
  const found = [];
  const last = q.body.reduce((at, l, i) => (OPTION_RE.test(l) ? i : at), -1);
  for (let i = 0; i < q.body.length; i++) {
    const l = q.body[i];
    const m = OPTION_RE.exec(l);
    if (m) { found.push({ letter: m[1], lines: [m[2]] }); continue; }
    if (!found.length || !l.trim()) continue;
    if (i > last && !q.body[i - 1].trim() && !/^(\s|[a-z])/.test(l)) break;
    found[found.length - 1].lines.push(l);
  }
  const rec = recommendedLetter(q.rec.join(' '));
  return found.map(({ letter, lines }) => ({
    letter,
    // Bold markers go, but not a ** inside code, such as a glob.
    text: oneLine(lines.join(' ')).replace(/(`[^`]*`)|\*\*(.+?)\*\*/g, (_, code, bold) => code || bold),
    recommended: letter === rec,
  }));
}

/**
 * The option letter a recommendation starts with ("A", "A, ...", "A) ...",
 * "A because ..."), or null when unclear: "A server table", "A or B", "A, B".
 */
function recommendedLetter(rec) {
  const m = /^([A-Z])(?:[,.:;)]+(?=\s|$)|\s+(?=because\b|since\b|[-–—(])|$)(.*)$/.exec(oneLine(rec.replace(/\*\*/g, '')));
  if (!m) return null;
  const another = /^\W*(?:(?:or|and)\s+[A-Z]\b|[A-Z](?:[,.:;)]|\s+(?:or|and|because|since)\b|$))/;
  return another.test(m[2]) ? null : m[1];
}

// ── prep.js --peek ───────────────────────────────────────────────────────────

function scriptPath() {
  const p = vscode.workspace.getConfiguration('factPrep').get('scriptPath') || '~/.claude/skills/fact-prep/prep.js';
  return String(p).replace(/^~(?=$|[\\/])/, os.homedir());
}

/**
 * How to run prep.js: the node in factPrep.nodePath, or else VS Code's own
 * runtime, which runs plain Node scripts when ELECTRON_RUN_AS_NODE is set.
 * The second needs no Node install and no PATH.
 */
function nodeCommand() {
  const p = vscode.workspace.getConfiguration('factPrep').get('nodePath');
  if (p) return { file: String(p), env: process.env };
  return { file: process.execPath, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } };
}

/** IDs named after "<label>: " in the status line, ranges expanded: Q1–Q3 → Q1, Q2, Q3. */
function idsAfter(status, label) {
  const m = new RegExp(`${label}: ([^.]*)`).exec(status);
  if (!m || m[1] === 'none') return [];
  const out = [];
  for (const part of m[1].split(', ')) {
    const r = /^([FQGV])(\d+)(?:–[FQGV](\d+))?$/.exec(part.trim());
    if (!r) continue;
    for (let n = Number(r[2]); n <= Number(r[3] || r[2]); n++) out.push(r[1] + n);
  }
  return out;
}

/** @returns {Promise<PeekOk | PeekFail>} */
function peek(dir) {
  return new Promise((resolve) => {
    const node = nodeCommand();
    cp.execFile(node.file, [scriptPath(), '--peek', dir], { timeout: 20000, env: node.env }, (err, stdout, stderr) => {
      if (err) {
        resolve({ ok: false, error: (stderr || err.message).trim() });
        return;
      }
      const lines = stdout.replace(/\r/g, '').split('\n');
      // An unclear PM reply follows what's to record, or stands alone.
      const at = lines.findIndex((l) => l === 'To record:' || l.startsWith('PM reply unclear'));
      // A note on what the script did ("Q1 waiting on PM.") can come before the status line.
      const head = at >= 0 ? lines.slice(0, at) : lines;
      // "Next:" is for the model, which numbers new items; not for the status bar.
      const status = (head.find((l) => l.startsWith('Open: ')) || '').replace(/\s*Next: [^.]*\.$/, '');
      resolve({
        ok: true,
        status,
        open: idsAfter(status, 'Open'),
        pm: idsAfter(status, 'Waiting on PM'),
        unconfirmed: idsAfter(status, 'Unconfirmed'),
        toRecord: at >= 0 ? lines.slice(at).filter((l) => l !== '' && l !== 'To record:') : [],
      });
    });
  });
}

/** @returns {Promise<Topic>} */
async function load(dir) {
  const questions = new Map();
  for (const name of ['questions.md', 'grilling.md', 'verify.md']) {
    const file = path.join(dir, name);
    for (const [id, q] of parseQuestions(readLines(file), file)) questions.set(id, q);
  }
  const facts = parseFacts(readLines(path.join(dir, 'facts.md')));
  return {
    dir,
    facts,
    questions,
    replies: parseReplies(readLines(path.join(dir, 'replies.md'))),
    peek: await peek(dir),
  };
}

// ── Edits ────────────────────────────────────────────────────────────────────
// Every edit reads the file from disk, changes it, and writes it straight back,
// keeping its line endings. Going through VS Code's document and save() fails
// when VS Code holds a copy older than what prep.js last wrote. An editor tab
// showing the file reloads by itself. One with unsaved edits is refused, so
// the write never lands on top of the user's typing.

function edit(file, fn) {
  const name = path.basename(file);
  const uri = vscode.Uri.file(file).toString();
  const open = vscode.workspace.textDocuments.find((d) => d.uri.toString() === uri);
  if (open && open.isDirty) throw new Error(`${name} has unsaved changes; save or revert it first`);
  // prep.js takes the same lock, so neither overwrites the other.
  const release = lock(path.dirname(file));
  try {
    const text = fs.readFileSync(file, 'utf8');
    const eol = text.includes('\r\n') ? '\r\n' : '\n';
    const lines = text.split(/\r?\n/);
    fn(lines);
    // Temp file, then rename: the file is never half written.
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, lines.join(eol));
    fs.renameSync(tmp, file);
  } finally {
    release();
  }
}

/**
 * Takes <topic folder>/.lock the way prep.js does: create it or wait, and take
 * over one older than 30 seconds, whose writer died. Waits at most 3 seconds:
 * a prep.js call holds it for well under that.
 */
function lock(dir) {
  const file = path.join(dir, '.lock');
  const start = Date.now();
  for (;;) {
    try {
      fs.writeFileSync(file, `${process.pid}\n`, { flag: 'wx' });
      return () => { try { fs.unlinkSync(file); } catch { /* gone already */ } };
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
    }
    let age = 0;
    try { age = Date.now() - fs.statSync(file).mtimeMs; } catch { continue; }
    if (age > 30000) { try { fs.unlinkSync(file); } catch { /* someone else took it */ } continue; }
    if (Date.now() - start > 3000) throw new Error('prep.js is still writing this topic; try again');
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
  }
}

/** Finds the fact's line at edit time, in case the file moved on. */
function factLine(lines, id) {
  const i = lines.findIndex((l) => { const m = FACT_RE.exec(l); return !!m && m[3] === id; });
  if (i < 0) throw new Error(`${id} is no longer in facts.md`);
  return i;
}

/** Collapses a text box's value to one line: prep.js reads these one line each. */
const oneLine = (s) => s.replace(/\s+/g, ' ').trim();

/** Sets the fact's box: ticked or not. */
function tick(dir, id, on = true) {
  edit(path.join(dir, 'facts.md'), (lines) => {
    const i = factLine(lines, id);
    lines[i] = (on ? '- [x]' : '- [ ]') + lines[i].slice(5);
  });
}

/** Adds "<KIND> Fn: text" after the last line of the fact's batch. */
function addNote(dir, kind, id, text) {
  edit(path.join(dir, 'facts.md'), (lines) => {
    let end = factLine(lines, id);
    for (let i = end + 1; i < lines.length; i++) {
      if (lines[i].startsWith('### ')) break;
      if (lines[i].trim()) end = i;
    }
    lines.splice(end + 1, 0, `${kind} ${id}: ${oneLine(text)}`);
  });
}

/** Marks these REPLY lines as read. Only the ones the user saw: a new one may have arrived meanwhile. */
function markRead(dir, seen) {
  edit(path.join(dir, 'replies.md'), (lines) => {
    lines.forEach((l, i) => { if (seen.includes(l)) lines[i] = l.replace(REPLY_RE, 'REPLY $1 (read): $3'); });
  });
}

/** Rewrites the question's "ANSWER Qn:" block with the given text. */
function answer(q, text) {
  // A later line that looks like a separator, header, question or answer would
  // end the block early for prep.js; a leading space keeps it plain text.
  const lines = text.split(/\r?\n/).map((l) => l.trimEnd()).filter((l) => l.trim())
    .map((l, i) => (i > 0 && /^(---\s*$|### |❓ |ANSWER [QGV]\d+:)/.test(l) ? ' ' + l : l));
  edit(q.file, (file) => {
    const start = file.findIndex((l) => l.startsWith(`ANSWER ${q.id}:`));
    if (start < 0) throw new Error(`ANSWER ${q.id}: is no longer in ${path.basename(q.file)}`);
    let end = start;
    for (let i = start + 1; i < file.length; i++) {
      const t = file[i];
      if (/^---\s*$/.test(t) || t.startsWith('### ') || t.startsWith('❓ ')) break;
      if (t.trim()) end = i;
    }
    const first = `ANSWER ${q.id}:${lines.length ? ' ' + lines[0] : ''}`;
    file.splice(start, end - start + 1, first, ...lines.slice(1));
  });
}

module.exports = { TOPIC_FILES, topicOf, load, parseQuestions, optionsOf, tick, addNote, markRead, answer };
