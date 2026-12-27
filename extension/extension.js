// @ts-check
// Prep: Review topic. One panel with three tabs: Replies lists the model's
// answers to what you asked; Facts and Questions show one item at a time, each
// walking the latest batch plus anything still pending. The status bar shows the topic's status line from `prep.js --peek`.
const vscode = require('vscode');
const path = require('path');
const crypto = require('crypto');
const prep = require('./prep');
const { basesFor, linkify, annotate } = require('./links');

/** @typedef {import('./prep').Topic} Topic */

/** @type {vscode.WebviewPanel | undefined} */
let panel;
/** @type {string | undefined} */
let dir;                      // the topic folder the panel shows
/** @type {Topic | undefined} */
let topic;
let tab = '';                 // 'replies' | 'facts' | 'questions', or '' until the topic has loaded
/** @type {{ facts: string | null, questions: string | null }} */
const pos = { facts: null, questions: null }; // the item on screen, by id
let generation = 0;           // only the newest refresh may land
let nonce = '';               // per panel, for the page's script
/** @type {Record<string, string> | null} */
let shown = null;             // the regions the page shows, once it is loaded
/** @type {string | null} */
let lastSeen = null;          // the last topic a tab or editor showed
/** @type {vscode.StatusBarItem} */
let bar;

/** @param {vscode.ExtensionContext} context */
function activate(context) {
  bar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 50);
  bar.command = 'factPrep.review';
  context.subscriptions.push(bar);

  context.subscriptions.push(vscode.commands.registerCommand('factPrep.review', review));

  // prep.js appends and commits while the panel is open; follow it.
  let timer;
  const watcher = vscode.workspace.createFileSystemWatcher('**/{facts,questions,grilling,verify,out-of-scope,replies,pm-questions,pm-inbox}.md');
  const changed = () => { clearTimeout(timer); timer = setTimeout(refresh, 250); };
  watcher.onDidChange(changed);
  watcher.onDidCreate(changed);
  watcher.onDidDelete(changed);
  context.subscriptions.push(watcher);
  context.subscriptions.push(vscode.window.onDidChangeActiveTextEditor(() => { if (!panel) refresh(); }));
  context.subscriptions.push(vscode.window.tabGroups.onDidChangeTabs(() => { if (!panel) refresh(); }));
  refresh();
}

/**
 * The topic of the file in view. activeTextEditor alone misses it when the
 * Prep panel has focus, or when the file is open in a preview or custom
 * editor, so the active tab comes first and visible editors last.
 */
function topicInView() {
  /** @type {any} */
  const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
  const uris = [];
  if (input?.uri) uris.push(input.uri);           // text, custom and notebook editors
  if (input?.modified) uris.push(input.modified); // diff editors
  if (vscode.window.activeTextEditor) uris.push(vscode.window.activeTextEditor.document.uri);
  for (const e of vscode.window.visibleTextEditors) uris.push(e.document.uri);
  for (const u of uris) {
    const d = u.scheme === 'file' ? prep.topicOf(u.fsPath) : null;
    if (d) return (lastSeen = d);
  }
  // A preview opened with "Open Preview" doesn't say which file it shows;
  // it's almost always the topic file you were just on.
  if (String(input?.viewType || '').includes('markdown.preview')) return lastSeen;
  return null;
}

/** The topic the status bar follows: the panel's, else the one in view. */
function current() {
  return panel && dir ? dir : topicInView();
}

async function refresh() {
  const d = current();
  if (!d) { bar.hide(); return; }
  const gen = ++generation;
  const t = await prep.load(d);
  if (gen !== generation) return; // a newer refresh started meanwhile
  if (d === dir) {
    // New replies come first, unless you are still working through this tab.
    const more = topic?.dir === d && unread(t).length > unread(topic).length;
    if (!tab || (more && !list(tab).some((x) => pending(tab, x)))) tab = unread(t).length ? 'replies' : tab || 'facts';
    topic = t;
  }
  if (t.peek.ok) {
    bar.text = `$(checklist) ${path.basename(d)}: ${t.peek.status || 'nothing yet'}`;
    bar.tooltip = 'Prep: Review topic';
  } else {
    bar.text = `$(warning) ${path.basename(d)}: prep.js failed`;
    bar.tooltip = t.peek.error;
  }
  bar.show();
  if (panel && d === dir) render();
}

async function review() {
  // With the panel in front there may be no topic file left in view.
  let d = topicInView() || (panel?.active ? dir : null);
  if (!d) d = await pick();
  if (!d) return;
  if (d !== dir) { dir = d; tab = ''; pos.facts = pos.questions = null; }
  if (!panel) {
    panel = vscode.window.createWebviewPanel('factPrep', 'Prep', vscode.ViewColumn.Active,
      { enableScripts: true, retainContextWhenHidden: true });
    nonce = crypto.randomBytes(16).toString('hex');
    shown = null;
    panel.onDidDispose(() => { panel = undefined; dir = undefined; topic = undefined; refresh(); });
    panel.webview.onDidReceiveMessage(onMessage);
  }
  panel.title = `Prep: ${path.basename(d)}`;
  panel.reveal();
  await refresh();
}

async function pick() {
  const files = await vscode.workspace.findFiles(`**/{${prep.TOPIC_FILES.join(',')}}`, '**/node_modules/**');
  const dirs = [...new Set(files.map((f) => path.dirname(f.fsPath)))].sort();
  if (!dirs.length) { vscode.window.showInformationMessage('No topics in this workspace: no folder has a facts.md, grilling.md or verify.md.'); return null; }
  const choice = await vscode.window.showQuickPick(
    dirs.map((d) => ({ label: path.basename(d), description: vscode.workspace.asRelativePath(path.dirname(d)), d })),
    { placeHolder: 'Topic to review' });
  return choice ? choice.d : null;
}

// ── Lists ────────────────────────────────────────────────────────────────────
// Prev/Next walk the latest batch, plus anything still pending from earlier
// batches, so finished items stay reachable without the whole history.

/** @returns {import('./prep').PeekOk | null} */
const peekOk = () => (topic && topic.peek.ok ? topic.peek : null);

/**
 * The newest batch that holds any of these items. Counted per kind: a batch
 * that only added questions must not empty the Facts tab, and the reverse.
 */
const latestBatch = (items) => items.reduce((n, x) => Math.max(n, x.batch), 0);

/** A fact still waiting on the user: unticked and uncorrected. */
const factPending = (f) => !!peekOk()?.unconfirmed.includes(f.id);
/** A question still waiting on the user: open, with no answer typed. */
const questionPending = (q) => !!peekOk()?.open.includes(q.id) && !q.answer.length;
const pending = (t, item) => (t === 'facts' ? factPending(item) : questionPending(item));

/** The replies the user hasn't marked as read. */
const unread = (t) => (t ? t.replies.filter((r) => !r.read) : []);

/** Live facts: the latest batch, and pending ones from earlier batches. */
function factList() {
  if (!topic) return [];
  const facts = [...topic.facts.values()].filter((f) => !f.dead);
  const latest = latestBatch(facts);
  return facts.filter((f) => f.batch === latest || factPending(f));
}

/** Questions (questions.md, grilling.md, then verify.md): the latest batch, and any still open or with PM. */
function questionList() {
  if (!topic) return [];
  const p = peekOk();
  const latest = latestBatch([...topic.questions.values()]);
  return [...topic.questions.values()].filter((q) =>
    q.batch === latest || !!p?.open.includes(q.id) || !!p?.pm.includes(q.id));
}

const list = (t) => (t === 'facts' ? factList() : t === 'questions' ? questionList() : []);

/** Index of the item on screen; lands on the first pending item if it's gone. */
function place(t) {
  const l = list(t);
  let i = l.findIndex((x) => x.id === pos[t]);
  if (i < 0) {
    i = Math.max(0, l.findIndex((x) => pending(t, x)));
    pos[t] = l[i] ? l[i].id : null;
  }
  return i;
}

/** Moves to the next pending item after `from`, else the first pending one. */
function advance(t, from) {
  const l = list(t);
  const start = l.findIndex((x) => x.id === from);
  let i = l.findIndex((x, k) => k > start && pending(t, x));
  if (i < 0) i = l.findIndex((x) => pending(t, x));
  if (i >= 0) pos[t] = l[i].id;
}

// ── Actions ──────────────────────────────────────────────────────────────────

async function onMessage(msg) {
  // The page's script has loaded: send every region, in case an update went
  // out before it could listen.
  if (msg.type === 'ready') { if (shown) panel?.webview.postMessage({ type: 'update', regions: shown }); return; }
  if (msg.type === 'open') { await open(msg); return; }
  if (!dir || !topic) { idle(); return; }
  if (msg.type === 'tab' || msg.type === 'nav') {
    if (msg.type === 'tab') tab = msg.tab;
    else {
      const l = list(tab);
      const i = Math.max(0, Math.min(l.length - 1, place(tab) + msg.delta));
      pos[tab] = l[i] ? l[i].id : null;
    }
    render();
    return;
  }
  // The write is a quick synchronous file edit; prep.js --peek is what's slow,
  // so it runs afterwards in the background. The panel moves on as soon as
  // the write succeeds, from its own copy of the change. If the write fails,
  // it stays put and says why.
  let wrote = false;
  try {
    wrote = write(msg);
  } catch (e) {
    vscode.window.showErrorMessage(`Prep: ${e instanceof Error ? e.message : e}`);
    refresh(); // part of an edit may have landed; catch up with the files
  }
  if (wrote) {
    // Before render(): it refills the boxes from the drafts the page still has.
    panel?.webview.postMessage({ type: 'saved', id: msg.id });
    applyLocally(msg);
    if (msg.type === 'read') tab = factList().some(factPending) || !questionList().some(questionPending) ? 'facts' : 'questions';
    if (msg.type === 'confirm' || msg.type === 'correct' || msg.type === 'answer') advance(tab, msg.id);
  }
  render();
  idle(); // give back the buttons the panel greyed out, even if nothing changed
  // Brings To record and the status line up to date. Starting it also voids
  // any refresh already running, which read the files before this edit.
  if (wrote) refresh();
}

/** Opens a linked file beside the panel, on its cited lines. */
async function open({ file, line, end }) {
  const uri = vscode.Uri.file(file);
  try {
    if ((await vscode.workspace.fs.stat(uri)).type & vscode.FileType.Directory) {
      await vscode.commands.executeCommand('revealInExplorer', uri);
      return;
    }
    /** @type {import('vscode').TextDocumentShowOptions} */
    const options = { viewColumn: panel?.viewColumn === vscode.ViewColumn.One ? vscode.ViewColumn.Beside : vscode.ViewColumn.One };
    if (line) options.selection = new vscode.Range(line - 1, 0, end - 1, Number.MAX_SAFE_INTEGER);
    await vscode.window.showTextDocument(uri, options);
  } catch (e) {
    vscode.window.showErrorMessage(`Prep: ${e instanceof Error ? e.message : e}`);
  }
}

const idle = () => { panel?.webview.postMessage({ type: 'idle' }); };

/** Writes the edit to the file. False when there was nothing to write. */
function write(msg) {
  if (!dir || !topic) return false;
  switch (msg.type) {
    case 'read':
      prep.markRead(dir, unread(topic).flatMap((r) => r.lines));
      return true;
    case 'confirm':
      prep.tick(dir, msg.id);
      if (msg.comment.trim()) prep.addNote(dir, 'COMMENT', msg.id, msg.comment);
      return true;
    case 'untick':
      prep.tick(dir, msg.id, false);
      return true;
    case 'comment':
    case 'correct':
      if (!msg.text.trim()) return false;
      prep.addNote(dir, msg.type === 'comment' ? 'COMMENT' : 'CORRECTION', msg.id, msg.text);
      return true;
    case 'answer': {
      const q = topic.questions.get(msg.id);
      if (!q || !msg.text.trim()) return false;
      prep.answer(q, msg.text);
      return true;
    }
  }
  return false;
}

const byNumber = (a, b) => Number(a.slice(1)) - Number(b.slice(1));
const oneLine = (s) => s.replace(/\s+/g, ' ').trim();

/**
 * Makes the same change to the panel's copy of the topic that write() made
 * to the file, so the panel can move on before prep.js --peek reports back.
 */
function applyLocally(msg) {
  if (!topic) return;
  const p = peekOk();
  const f = topic.facts.get(msg.id);
  const q = topic.questions.get(msg.id);
  const settled = () => { if (p) p.unconfirmed = p.unconfirmed.filter((x) => x !== msg.id); };
  switch (msg.type) {
    case 'read':
      for (const r of unread(topic)) r.read = true;
      break;
    case 'confirm':
      if (f) {
        f.ticked = true;
        if (msg.comment.trim()) f.notes.push({ kind: 'COMMENT', text: oneLine(msg.comment), seen: false });
      }
      settled();
      break;
    case 'untick':
      if (f) f.ticked = false;
      if (p && f && !f.notes.some((n) => n.kind === 'CORRECTION') && !p.unconfirmed.includes(msg.id)) {
        p.unconfirmed = [...p.unconfirmed, msg.id].sort(byNumber);
      }
      break;
    case 'comment':
      if (f) f.notes.push({ kind: 'COMMENT', text: oneLine(msg.text), seen: false });
      break;
    case 'correct':
      if (f) f.notes.push({ kind: 'CORRECTION', text: oneLine(msg.text), seen: false });
      settled();
      break;
    case 'answer':
      if (q) q.answer = msg.text.split(/\r?\n/).filter((l) => l.trim());
      break;
  }
}

// ── Rendering ────────────────────────────────────────────────────────────────

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
/** Folders a cited path may be relative to; set by render() for its topic. */
let bases = [];
const inline = (s) => annotate(linkify(esc(s).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>').replace(/`([^`]+)`/g, '<code>$1</code>'), bases), describe);

/** What a fact or question number refers to, for its hover. */
function describe(id) {
  const f = topic?.facts.get(id);
  if (f) {
    // A struck line ends "~~ replaced by F9"; say so up front.
    const struck = /^(.*?)~~ replaced by (F\d+)(.*)$/.exec(f.text);
    return struck ? `(struck, replaced by ${struck[2]}) ${struck[1]}${struck[3]}` : f.text;
  }
  const q = topic?.questions.get(id);
  if (!q) return undefined;
  return q.answer.length ? `${q.title}\nAnswer: ${q.answer.join(' ')}` : q.title;
}

/** Just enough markdown for prep.js's questions: paragraphs, "- " lists, bold, code. */
function md(lines) {
  let html = '';
  let list = false;
  for (const l of lines) {
    if (/^- /.test(l)) {
      if (!list) { html += '<ul>'; list = true; }
      html += `<li>${inline(l.slice(2))}</li>`;
      continue;
    }
    if (list) { html += '</ul>'; list = false; }
    if (l.trim()) html += `<p>${inline(l)}</p>`;
  }
  return list ? html + '</ul>' : html;
}

const NOTE_LABEL = { CORRECTION: 'Correction', COMMENT: 'Comment' };

function notes(f) {
  if (!f.notes.length) return '';
  const li = f.notes.map((x) => `<li>${NOTE_LABEL[x.kind]}: ${inline(x.text)}`
    + `${x.seen ? ' <span class="badge">seen</span>' : ''}</li>`);
  return `<ul class="notes">${li.join('')}</ul>`;
}

/**
 * Where a fact came from, read off its citation: `(src: ...)` is from the
 * code, `(Qn)`, `(Gn)` or `(Vn)` is the user's answer, `(replaces Fn)` alone is the
 * user's correction, and no citation is the model's own claim. Display only; the files carry no new syntax.
 */
function provenance(text) {
  if (/\(src: [^)]*\)/.test(text)) return 'from code';
  if (/\([QGV][0-9]+\)/.test(text)) return 'your answer';
  if (/\(replaces F[0-9]+\)/.test(text)) return 'your correction';
  return 'model claim';
}

/**
 * A fact's group is a `[name] ` prefix on its text. The card shows it as a
 * heading, with the fact's place among that group's facts in the list.
 */
const GROUP = /^\[([^\]]+)\]\s+/;
const groupOf = (f) => GROUP.exec(f.text)?.[1];

function groupHeading(f) {
  const name = groupOf(f);
  if (!name) return '';
  const same = factList().filter((x) => groupOf(x) === name);
  return `<div class="id"><strong>${esc(name)}</strong> · ${same.findIndex((x) => x.id === f.id) + 1} of ${same.length}</div>`;
}

function factCard(f, i, n, left) {
  const id = esc(f.id);
  const open = factPending(f);
  // The main button sits above the fact, so it stays put however long the
  // fact is. The row keeps its height when empty, so the text doesn't move.
  let state = '';
  let main = '';
  let actions;
  if (open) {
    main = `<button data-act="confirm" data-id="${id}">✓ Confirm</button>`;
    actions = `
      <label for="comment">Comment (optional, saved when you confirm)</label>
      <textarea id="comment" rows="2" data-draft="${id}:comment"></textarea>
      <label for="correction">Correction</label>
      <textarea id="correction" rows="2" data-draft="${id}:correction"></textarea>
      <div class="row"><button data-act="correct" data-id="${id}">Send correction</button></div>`;
  } else if (f.ticked) {
    state = ' <span class="done">✓ Confirmed</span>';
    main = `<button class="secondary" data-act="untick" data-id="${id}">Untick</button>`;
    actions = `
      <label for="comment">Add a comment</label>
      <textarea id="comment" rows="2" data-draft="${id}:comment"></textarea>
      <div class="row"><button data-act="comment" data-id="${id}">Add comment</button></div>`;
  } else {
    state = ' <span class="done">Correction sent</span>';
    actions = '';
  }
  return `
    ${nav(i, n, `${left} left`)}
    <div class="card">
      <div class="row main">${main}</div>
      ${groupHeading(f)}
      <div class="id">${id} <span class="badge">${provenance(f.text)}</span>${state}</div>
      <div class="text">${inline(f.text.replace(GROUP, ''))}</div>
      ${notes(f)}
      ${actions}
    </div>`;
}

function questionCard(q, i, n, left) {
  const p = peekOk();
  const id = esc(q.id);
  const isOpen = !!p?.open.includes(q.id);
  const isPm = !!p?.pm.includes(q.id);
  let state = '';
  if (isPm) state = ' <span class="badge">waiting on PM</span>';
  else if (isOpen && q.answer.length) state = ' <span class="badge">answered, not yet recorded</span>';
  else if (!isOpen) state = ' <span class="done">✓ Closed</span>';
  // A PM's answer arrives later as an ordinary answer, so a PM question stays editable.
  const editable = isOpen || isPm;
  // "-> none" renders as "No recommendation": nothing to accept.
  const noRec = q.rec.join(' ').trim() === 'No recommendation';
  const options = prep.optionsOf(q);
  // Lettered options are picked one by one, so they replace "Use recommendation".
  const optionButtons = options.map((o) => {
    const label = `${o.letter}${o.recommended ? ' (recommended)' : ''}`;
    return `<button class="secondary" data-act="option" data-text="${esc(`${o.letter}) ${o.text}`)}" aria-label="${esc(`${label}: ${o.text}`)}">${esc(label)}</button>`;
  });
  const answer = editable ? `
      ${optionButtons.length ? `<div class="row" role="group" aria-label="Fill the answer with an option">${optionButtons.join('')}</div>` : ''}
      <label for="answer">Answer</label>
      <textarea id="answer" rows="4" data-draft="${id}:answer">${esc(q.answer.join('\n'))}</textarea>
      <div class="row">
        <button data-act="answer" data-id="${id}">Save answer</button>
        ${noRec || optionButtons.length ? '' : '<button class="secondary" data-act="acceptRec">Use recommendation</button>'}
        <button class="secondary" data-act="quick" data-text="pm question" data-id="${id}">PM question</button>
        <button class="secondary" data-act="quick" data-text="out of scope" data-id="${id}">Out of scope</button>
      </div>
      <textarea id="rec" hidden>${esc(q.rec.filter((l) => l.trim()).join('\n'))}</textarea>`
    : (q.answer.length ? `<div class="answer"><strong>Answer:</strong> ${md(q.answer)}</div>` : '');
  return `
    ${nav(i, n, `${left} unanswered`)}
    <div class="card">
      <div class="id">${id}${state}</div>
      <div class="title">${inline(q.title)}</div>
      <div class="body">${md(q.body)}</div>
      ${q.cause ? `<p class="cause">Why it was missed: ${esc(q.cause)}</p>` : ''}
      ${q.rec.length ? `<div class="rec">➡️ ${md(q.rec)}</div>` : ''}
      ${q.drafts.length ? `<div class="cause">Recorded if you accept every recommendation:<ul>${q.drafts.map((d) => `<li>${inline(d)}</li>`).join('')}</ul></div>` : ''}
      ${answer}
    </div>`;
}

/** Every reply on one page: the new ones first, then those already read, newest first. */
function repliesPage() {
  const fresh = unread(topic);
  const old = (topic?.replies || []).filter((r) => r.read).reverse();
  if (!fresh.length && !old.length) return '<p class="empty">No replies yet. When you ask something in an answer, a comment or a correction, the reply shows here.</p>';
  const card = (r) => {
    const about = topic?.questions.get(r.id)?.title || topic?.facts.get(r.id)?.text.replace(GROUP, '') || '';
    return `<div class="card reply">
      <div class="id">${inline(r.id)} <span class="about">${inline(about)}</span></div>
      ${r.asked ? `<p class="cause">You: ${inline(r.asked)}</p>` : ''}
      ${r.text.map((x) => `<p>${inline(x)}</p>`).join('')}
    </div>`;
  };
  return `
    <div class="row main">${fresh.length ? `<button data-act="read">✓ Got it</button>` : '<span class="empty">No new replies.</span>'}</div>
    ${fresh.map(card).join('')}
    ${old.length ? `<h3>Earlier</h3><div class="old">${old.map(card).join('')}</div>` : ''}`;
}

function nav(i, n, left) {
  return `<div class="nav">
      <button class="secondary" data-act="nav" data-delta="-1" ${i <= 0 ? 'disabled' : ''}>‹ Prev</button>
      <span>${i + 1} / ${n} · ${esc(left)}</span>
      <button class="secondary" data-act="nav" data-delta="1" ${i >= n - 1 ? 'disabled' : ''}>Next ›</button>
    </div>`;
}

function render() {
  if (!panel || !topic) return;
  const p = topic.peek;
  bases = basesFor(topic.dir, (vscode.workspace.workspaceFolders || []).map((w) => w.uri.fsPath));
  let main;
  const facts = factList();
  const questions = questionList();
  const factsLeft = p.ok ? p.unconfirmed.length : 0;
  const questionsLeft = [...topic.questions.values()].filter(questionPending).length;
  if (!p.ok) {
    main = `<div class="error"><strong>prep.js --peek failed.</strong><pre>${esc(p.error)}</pre>
      Check the <code>factPrep.nodePath</code> and <code>factPrep.scriptPath</code> settings.</div>`;
  } else if (tab === 'replies') {
    main = repliesPage();
  } else if (tab === 'facts') {
    const i = place('facts');
    main = facts.length ? factCard(facts[i], i, facts.length, factsLeft) : '<p class="empty">No facts in the latest batch.</p>';
  } else {
    const i = place('questions');
    const warn = factsLeft ? `<p class="warn">${factsLeft} fact${factsLeft === 1 ? '' : 's'} unconfirmed</p>` : '';
    main = warn + (questions.length ? questionCard(questions[i], i, questions.length, questionsLeft) : '<p class="empty">No open questions.</p>');
  }
  const record = p.ok && p.toRecord.length
    ? `<h3>To record</h3><pre class="record">${esc(p.toRecord.join('\n'))}</pre>` : '';
  /** @type {Record<string, string>} */
  const regions = {
    tabs: `
    <button class="${tab === 'replies' ? 'on' : 'secondary'}" data-act="tab" data-tab="replies">Replies (${unread(topic).length})</button>
    <button class="${tab === 'facts' ? 'on' : 'secondary'}" data-act="tab" data-tab="facts">Facts (${factsLeft})</button>
    <button class="${tab === 'questions' ? 'on' : 'secondary'}" data-act="tab" data-tab="questions">Questions (${questionsLeft})</button>`,
    status: p.ok ? esc(p.status || 'Nothing written for this topic yet.') : '',
    main,
    record,
  };
  // Replacing the page throws away focus and the caret, and prep.js --peek
  // reports back while you type. So the page is written once, and after that
  // only the regions that changed are sent to it.
  if (shown) {
    /** @type {Record<string, string>} */
    const changed = {};
    for (const k of Object.keys(regions)) if (regions[k] !== shown[k]) changed[k] = regions[k];
    shown = regions;
    if (Object.keys(changed).length) panel.webview.postMessage({ type: 'update', regions: changed });
    return;
  }
  shown = regions;
  panel.webview.html = `<!DOCTYPE html>
<html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';">
<style>
  body { font-family: var(--vscode-font-family); font-size: var(--vscode-font-size); color: var(--vscode-foreground); padding: 0 16px 16px; }
  .tabs { display: flex; gap: 4px; margin: 12px 0; }
  .tabs button.on { background: var(--vscode-button-background); color: var(--vscode-button-foreground); }
  .status { color: var(--vscode-descriptionForeground); margin-bottom: 8px; }
  .nav { display: flex; align-items: center; gap: 8px; margin-bottom: 8px; }
  .card { border: 1px solid var(--vscode-panel-border); border-radius: 4px; padding: 12px; }
  .id { font-weight: bold; color: var(--vscode-textLink-foreground); }
  .text, .title { font-size: 1.15em; margin: 6px 0 12px; }
  .title { font-weight: bold; }
  .rec { border-left: 3px solid var(--vscode-textLink-foreground); padding-left: 8px; margin: 8px 0; }
  .rec p:first-child { display: inline; }
  .cause { color: var(--vscode-descriptionForeground); }
  .done { font-weight: normal; color: var(--vscode-testing-iconPassed, var(--vscode-descriptionForeground)); }
  .notes { margin: 0 0 8px; padding-left: 18px; color: var(--vscode-descriptionForeground); }
  .answer { margin-top: 8px; }
  .reply { margin-bottom: 8px; }
  .reply p { margin: 6px 0 0; }
  .about { font-weight: normal; color: var(--vscode-descriptionForeground); }
  .old { opacity: 0.75; }
  .ref { border-bottom: 1px dotted currentColor; cursor: pointer; }
  #tip { position: fixed; z-index: 1; max-width: min(420px, calc(100vw - 24px)); max-height: 50vh; overflow: auto;
    box-sizing: border-box; padding: 8px 10px; white-space: pre-wrap; font-weight: normal; font-size: var(--vscode-font-size);
    color: var(--vscode-editorHoverWidget-foreground); background: var(--vscode-editorHoverWidget-background);
    border: 1px solid var(--vscode-editorHoverWidget-border); border-radius: 4px; }
  .badge { font-weight: normal; font-size: 0.85em; color: var(--vscode-descriptionForeground); }
  label { display: block; margin-top: 10px; color: var(--vscode-descriptionForeground); }
  textarea { width: 100%; box-sizing: border-box; font-family: inherit; font-size: inherit;
    color: var(--vscode-input-foreground); background: var(--vscode-input-background); border: 1px solid var(--vscode-input-border, transparent); }
  .row { display: flex; gap: 6px; margin-top: 6px; flex-wrap: wrap; }
  .row.main { margin: 0 0 10px; min-height: 26px; }
  button { color: var(--vscode-button-foreground); background: var(--vscode-button-background); border: none; padding: 4px 10px; cursor: pointer; }
  button.secondary { color: var(--vscode-button-secondaryForeground); background: var(--vscode-button-secondaryBackground); }
  button:disabled { opacity: 0.4; cursor: default; }
  a { color: var(--vscode-textLink-foreground); }
  .warn { color: var(--vscode-editorWarning-foreground); }
  .empty { color: var(--vscode-descriptionForeground); }
  .record { white-space: pre-wrap; background: var(--vscode-textCodeBlock-background); padding: 8px; }
  .error pre { white-space: pre-wrap; }
</style></head>
<body>
  <div class="tabs" id="r-tabs">${regions.tabs}</div>
  <div class="status" id="r-status">${regions.status}</div>
  <div id="r-main">${regions.main}</div>
  <div id="r-record">${regions.record}</div>
  <div id="tip" hidden></div>
<script nonce="${nonce}">
  const vscode = acquireVsCodeApi();
  const val = (id) => { const el = document.getElementById(id); return el ? el.value : ''; };

  // The panel re-renders whenever a topic file changes, which can be while
  // you type. Drafts are kept per item and field, and dropped once the
  // extension says they are in the file.
  const drafts = (vscode.getState() || {}).drafts || {};
  const keep = () => vscode.setState({ drafts });
  const fill = () => {
    for (const t of document.querySelectorAll('textarea[data-draft]')) {
      if (drafts[t.dataset.draft] !== undefined) t.value = drafts[t.dataset.draft];
    }
  };
  fill();
  document.body.addEventListener('input', (e) => {
    const t = e.target;
    if (t instanceof HTMLTextAreaElement && t.dataset.draft) { drafts[t.dataset.draft] = t.value; keep(); }
  });

  // Hovering (or clicking) a fact or question number shows what it refers to.
  // Drawn here: the built-in title tooltip doesn't reliably appear in a webview.
  const tip = document.getElementById('tip');
  const showTip = (e) => {
    if (tip.contains(e.target)) return;
    const ref = e.target.closest('.ref');
    if (!ref) { tip.hidden = true; return; }
    tip.textContent = ref.dataset.tip;
    tip.hidden = false;
    const at = ref.getBoundingClientRect();
    tip.style.left = Math.max(8, Math.min(at.left, window.innerWidth - tip.offsetWidth - 8)) + 'px';
    const below = at.bottom + tip.offsetHeight <= window.innerHeight;
    tip.style.top = Math.max(8, below ? at.bottom : at.top - tip.offsetHeight) + 'px';
  };
  document.body.addEventListener('mouseover', showTip);
  document.body.addEventListener('click', showTip);
  document.documentElement.addEventListener('mouseleave', () => { tip.hidden = true; });

  // Swaps in the regions that changed. If the box you're typing in is
  // redrawn, its draft, focus, caret and scroll come back.
  const update = (regions) => {
    tip.hidden = true; // its number may be gone
    const a = document.activeElement;
    const key = a instanceof HTMLTextAreaElement ? a.dataset.draft : undefined;
    const caret = key ? [a.selectionStart, a.selectionEnd, a.selectionDirection, a.scrollTop] : null;
    for (const [k, h] of Object.entries(regions)) {
      const el = document.getElementById('r-' + k);
      if (el) el.innerHTML = h;
    }
    fill();
    if (!key || document.activeElement === a) return;
    const t = [...document.querySelectorAll('textarea[data-draft]')].find((x) => x.dataset.draft === key);
    if (!t) return;
    t.focus();
    t.setSelectionRange(caret[0], caret[1], caret[2]);
    t.scrollTop = caret[3];
  };
  /** Puts text in the answer box as a draft, to edit or save. */
  const fillAnswer = (text) => {
    const a = document.getElementById('answer');
    a.value = text;
    drafts[a.dataset.draft] = a.value;
    keep();
    a.focus();
  };
  // The item's drafts as they were when its edit was sent. Anything typed
  // after that isn't in the file, so it stays.
  let sent = {};
  const send = (id) => {
    sent = Object.fromEntries(Object.entries(drafts).filter(([k]) => k.startsWith(id + ':')));
  };
  const saved = (id) => {
    for (const [k, v] of Object.entries(sent)) if (k.startsWith(id + ':') && drafts[k] === v) delete drafts[k];
    sent = {};
    keep();
  };

  // One edit at a time: an edit greys out the buttons that were live, and the
  // extension's "idle" message gives back exactly those. A re-render isn't
  // enough: an edit that changes nothing leaves the page as it was.
  let held = [];
  const hold = () => {
    held = [...document.querySelectorAll('button')].filter((x) => !x.disabled);
    for (const x of held) x.disabled = true;
  };
  window.addEventListener('message', (e) => {
    if (e.data && e.data.type === 'idle') { for (const x of held) x.disabled = false; held = []; }
    if (e.data && e.data.type === 'saved') saved(e.data.id);
    if (e.data && e.data.type === 'update') update(e.data.regions);
  });

  /** The message a button sends, or null when there's nothing to send. */
  const message = (b) => {
    const id = b.dataset.id;
    const text = (field) => val(field).trim() ? val(field) : null;
    switch (b.dataset.act) {
      case 'read': return { type: 'read' };
      case 'confirm': return { type: 'confirm', id, comment: val('comment') };
      case 'untick': return { type: 'untick', id };
      case 'comment': return text('comment') && { type: 'comment', id, text: val('comment') };
      case 'correct': return text('correction') && { type: 'correct', id, text: val('correction') };
      case 'answer': return text('answer') && { type: 'answer', id, text: val('answer') };
      case 'quick': return { type: 'answer', id, text: b.dataset.text };
    }
    return null;
  };

  document.body.addEventListener('click', (e) => {
    const link = e.target.closest('a[data-file]');
    if (link) {
      e.preventDefault();
      const { file, line, end } = link.dataset;
      return vscode.postMessage({ type: 'open', file, line: Number(line || 0), end: Number(end || 0) });
    }
    const b = e.target.closest('button[data-act]');
    if (!b || b.disabled) return;
    switch (b.dataset.act) {
      case 'tab': return vscode.postMessage({ type: 'tab', tab: b.dataset.tab });
      case 'nav': return vscode.postMessage({ type: 'nav', delta: Number(b.dataset.delta) });
      case 'acceptRec': return fillAnswer(document.getElementById('rec').value);
      case 'option': return fillAnswer(b.dataset.text);
    }
    const msg = message(b);
    if (!msg) return; // an empty box: nothing to save
    send(msg.id);
    hold();
    vscode.postMessage(msg);
  });
  vscode.postMessage({ type: 'ready' });
</script>
</body></html>`;
}

function deactivate() {}

module.exports = { activate, deactivate };
