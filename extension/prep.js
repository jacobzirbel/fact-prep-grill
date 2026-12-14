// @ts-check
// Reading and writing one ticket's .prep files.
//
// Which items are open comes from `prep.sh --peek`, never from this file: the
// script is the one place that decides what is open, unconfirmed or still to
// record. This file only parses the files to show an item, and makes the
// user's edits: tick a box, fill an ANSWER line, add a CORRECTION or COMMENT.
const vscode = require('vscode');
const cp = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

/**
 * @typedef {{ id: string, text: string, line: number, ticked: boolean }} Fact
 * @typedef {{ id: string, title: string, body: string[], rec: string[],
 *             answer: string[], answerLine: number, answerEnd: number, file: string }} Question
 * @typedef {{ ok: true, status: string, open: string[], pm: string[],
 *             unconfirmed: string[], toRecord: string[] }} PeekOk
 * @typedef {{ ok: false, error: string }} PeekFail
 * @typedef {{ dir: string, facts: Map<string, Fact>, questions: Map<string, Question>,
 *             peek: PeekOk | PeekFail }} Ticket
 */

/** The ticket folder (`.../.prep/<ticket>`) holding this file, or null. */
function ticketOf(file) {
  const dir = path.dirname(file);
  return path.basename(path.dirname(dir)) === '.prep' ? dir : null;
}

/** Text of a file on disk: what prep.sh --peek sees too. */
function readLines(file) {
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split(/\r?\n/) : [];
}

const FACT_RE = /^- \[([ xX])\] (~~)?\*\*(F\d+)\*\* (.*)$/;

/** @returns {Map<string, Fact>} */
function parseFacts(lines) {
  const facts = new Map();
  lines.forEach((l, i) => {
    const m = FACT_RE.exec(l);
    if (m) facts.set(m[3], { id: m[3], text: m[4], line: i, ticked: m[1] !== ' ' });
  });
  return facts;
}

const QUESTION_RE = /^❓ \*\*([QG]\d+)\*\* - \*\*(.*?)\*\*:\s?(.*)$/;

/** @returns {Map<string, Question>} */
function parseQuestions(lines, file) {
  const qs = new Map();
  /** @type {Question | null} */
  let q = null;
  let part = 'body';
  lines.forEach((l, i) => {
    const head = QUESTION_RE.exec(l);
    if (head) {
      q = { id: head[1], title: head[2], body: head[3] ? [head[3]] : [], rec: [],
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

// ── prep.sh --peek ───────────────────────────────────────────────────────────

/** Forward slashes: Git Bash takes C:/Users/... but not every backslash path. */
const slash = (p) => p.replace(/\\/g, '/');

function scriptPath() {
  const p = vscode.workspace.getConfiguration('factPrep').get('scriptPath') || '~/.claude/skills/fact-prep/prep.sh';
  return String(p).replace(/^~(?=$|[\\/])/, os.homedir());
}

function bashPath() {
  const p = vscode.workspace.getConfiguration('factPrep').get('bashPath');
  if (p) return String(p);
  return process.platform === 'win32' ? 'C:\\Program Files\\Git\\bin\\bash.exe' : 'bash';
}

/** IDs named after "<label>: " in the status line, ranges expanded: Q1–Q3 → Q1, Q2, Q3. */
function idsAfter(status, label) {
  const m = new RegExp(`${label}: ([^.]*)`).exec(status);
  if (!m || m[1] === 'none') return [];
  const out = [];
  for (const part of m[1].split(', ')) {
    const r = /^([FQG])(\d+)(?:–[FQG](\d+))?$/.exec(part.trim());
    if (!r) continue;
    for (let n = Number(r[2]); n <= Number(r[3] || r[2]); n++) out.push(r[1] + n);
  }
  return out;
}

/** @returns {Promise<PeekOk | PeekFail>} */
function peek(dir) {
  return new Promise((resolve) => {
    cp.execFile(bashPath(), [slash(scriptPath()), '--peek', slash(dir)], { timeout: 20000 }, (err, stdout, stderr) => {
      if (err) {
        resolve({ ok: false, error: (stderr || err.message).trim() });
        return;
      }
      const lines = stdout.replace(/\r/g, '').split('\n');
      const at = lines.indexOf('To record:');
      const status = lines[0] && at !== 0 ? lines[0] : '';
      resolve({
        ok: true,
        status,
        open: idsAfter(status, 'Open'),
        pm: idsAfter(status, 'Waiting on PM'),
        unconfirmed: idsAfter(status, 'Unconfirmed'),
        toRecord: at >= 0 ? lines.slice(at + 1).filter((l) => l !== '') : [],
      });
    });
  });
}

/** @returns {Promise<Ticket>} */
async function load(dir) {
  const questions = new Map();
  for (const name of ['questions.md', 'grilling.md']) {
    const file = path.join(dir, name);
    for (const [id, q] of parseQuestions(readLines(file), file)) questions.set(id, q);
  }
  return {
    dir,
    facts: parseFacts(readLines(path.join(dir, 'facts.md'))),
    questions,
    peek: await peek(dir),
  };
}

// ── Edits ────────────────────────────────────────────────────────────────────
// Every edit goes through the open document and saves at once, so an editor
// showing the file stays in step, and prep.sh never finds unsaved edits.

async function edit(file, fn) {
  const name = path.basename(file);
  const doc = await vscode.workspace.openTextDocument(file);
  // Saving would also write the user's own unsaved edits, or fight a newer
  // version prep.sh just wrote.
  if (doc.isDirty) throw new Error(`${name} has unsaved changes; save or revert it first`);
  const eol = doc.eol === vscode.EndOfLine.CRLF ? '\r\n' : '\n';
  const we = new vscode.WorkspaceEdit();
  fn(doc, we, eol);
  if (!(await vscode.workspace.applyEdit(we))) throw new Error(`could not edit ${name}`);
  if (!(await doc.save())) throw new Error(`could not save ${name}; it may have changed on disk`);
}

/** Finds the fact's line again at edit time, in case the file moved on. */
function factLine(doc, id) {
  for (let i = 0; i < doc.lineCount; i++) {
    const m = FACT_RE.exec(doc.lineAt(i).text);
    if (m && m[3] === id) return i;
  }
  throw new Error(`${id} is no longer in facts.md`);
}

/** Collapses a text box's value to one line: prep.sh reads these one line each. */
const oneLine = (s) => s.replace(/\s+/g, ' ').trim();

function tick(dir, id) {
  return edit(path.join(dir, 'facts.md'), (doc, we) => {
    const i = factLine(doc, id);
    we.replace(doc.uri, new vscode.Range(i, 0, i, 5), '- [x]');
  });
}

/** Adds "<KIND> Fn: text" after the last line of the fact's batch. */
function addNote(dir, kind, id, text) {
  return edit(path.join(dir, 'facts.md'), (doc, we, eol) => {
    let end = factLine(doc, id);
    for (let i = end + 1; i < doc.lineCount; i++) {
      const t = doc.lineAt(i).text;
      if (t.startsWith('### ')) break;
      if (t.trim()) end = i;
    }
    we.insert(doc.uri, doc.lineAt(end).range.end, `${eol}${kind} ${id}: ${oneLine(text)}`);
  });
}

/** Rewrites the question's "ANSWER Qn:" block with the given text. */
function answer(q, text) {
  // A later line that looks like a separator, header, question or answer would
  // end the block early for prep.sh; a leading space keeps it plain text.
  const lines = text.split(/\r?\n/).map((l) => l.trimEnd()).filter((l) => l.trim())
    .map((l, i) => (i > 0 && /^(---\s*$|### |❓ |ANSWER [QG]\d+:)/.test(l) ? ' ' + l : l));
  return edit(q.file, (doc, we, eol) => {
    let start = -1;
    for (let i = 0; i < doc.lineCount; i++) {
      if (doc.lineAt(i).text.startsWith(`ANSWER ${q.id}:`)) { start = i; break; }
    }
    if (start < 0) throw new Error(`ANSWER ${q.id}: is no longer in ${path.basename(q.file)}`);
    let end = start;
    for (let i = start + 1; i < doc.lineCount; i++) {
      const t = doc.lineAt(i).text;
      if (/^---\s*$/.test(t) || t.startsWith('### ') || t.startsWith('❓ ')) break;
      if (t.trim()) end = i;
    }
    const first = `ANSWER ${q.id}:${lines.length ? ' ' + lines[0] : ''}`;
    we.replace(doc.uri, new vscode.Range(start, 0, end, doc.lineAt(end).text.length),
      [first, ...lines.slice(1)].join(eol));
  });
}

module.exports = { ticketOf, load, tick, addNote, answer };
