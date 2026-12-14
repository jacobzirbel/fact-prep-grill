// @ts-check
// Prep: Review ticket. One panel, one item on screen at a time: unconfirmed
// facts first, then open questions. The status bar shows the ticket's status
// line from `prep.sh --peek`.
const vscode = require('vscode');
const path = require('path');
const crypto = require('crypto');
const prep = require('./prep');

/** @typedef {import('./prep').Ticket} Ticket */

/** @type {vscode.WebviewPanel | undefined} */
let panel;
/** @type {string | undefined} */
let dir;                      // the ticket folder the panel shows
/** @type {Ticket | undefined} */
let ticket;
let tab = 'facts';            // 'facts' | 'questions'
const at = { facts: 0, questions: 0 };
let started = false;          // the questions tab opens on its first unanswered item
let busy = false;             // an edit is running; ignore clicks until it's done
let generation = 0;           // only the newest refresh may land
let nonce = '';               // per panel, so an unchanged page can skip re-rendering
let html = '';                // the page last rendered
/** @type {string | null} */
let lastSeen = null;          // the last ticket a tab or editor showed
/** @type {vscode.StatusBarItem} */
let bar;

/** @param {vscode.ExtensionContext} context */
function activate(context) {
  bar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 50);
  bar.command = 'factPrep.review';
  context.subscriptions.push(bar);

  context.subscriptions.push(vscode.commands.registerCommand('factPrep.review', review));

  // prep.sh appends and commits while the panel is open; follow it.
  let timer;
  const watcher = vscode.workspace.createFileSystemWatcher('**/.prep/**');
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
 * The ticket of the file in view. activeTextEditor alone misses it when the
 * Prep panel has focus, or when the file is open in a preview or custom
 * editor, so the active tab comes first and visible editors last.
 */
function ticketInView() {
  /** @type {any} */
  const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
  const uris = [];
  if (input?.uri) uris.push(input.uri);           // text, custom and notebook editors
  if (input?.modified) uris.push(input.modified); // diff editors
  if (vscode.window.activeTextEditor) uris.push(vscode.window.activeTextEditor.document.uri);
  for (const e of vscode.window.visibleTextEditors) uris.push(e.document.uri);
  for (const u of uris) {
    const d = u.scheme === 'file' ? prep.ticketOf(u.fsPath) : null;
    if (d) return (lastSeen = d);
  }
  // A preview opened with "Open Preview" doesn't say which file it shows;
  // it's almost always the ticket file you were just on.
  if (String(input?.viewType || '').includes('markdown.preview')) return lastSeen;
  return null;
}

/** The ticket the status bar follows: the panel's, else the one in view. */
function current() {
  return panel && dir ? dir : ticketInView();
}

async function refresh() {
  const d = current();
  if (!d) { bar.hide(); return; }
  const gen = ++generation;
  const t = await prep.load(d);
  if (gen !== generation) return; // a newer refresh started meanwhile
  if (d === dir) ticket = t;
  if (t.peek.ok) {
    bar.text = `$(checklist) ${path.basename(d)}: ${t.peek.status || 'nothing yet'}`;
    bar.tooltip = 'Prep: Review ticket';
  } else {
    bar.text = `$(warning) ${path.basename(d)}: prep.sh failed`;
    bar.tooltip = t.peek.error;
  }
  bar.show();
  if (panel && d === dir) render();
}

async function review() {
  let d = ticketInView();
  if (!d) d = await pick();
  if (!d) return;
  if (d !== dir) { dir = d; tab = 'facts'; at.facts = at.questions = 0; started = false; }
  if (!panel) {
    panel = vscode.window.createWebviewPanel('factPrep', 'Prep', vscode.ViewColumn.Beside,
      { enableScripts: true, retainContextWhenHidden: true });
    nonce = crypto.randomBytes(16).toString('hex');
    html = '';
    panel.onDidDispose(() => { panel = undefined; dir = undefined; ticket = undefined; refresh(); });
    panel.webview.onDidReceiveMessage(onMessage);
  }
  panel.title = `Prep: ${path.basename(d)}`;
  panel.reveal();
  await refresh();
}

async function pick() {
  const files = await vscode.workspace.findFiles('**/.prep/*/{facts,questions,grilling}.md', '**/node_modules/**');
  const dirs = [...new Set(files.map((f) => path.dirname(f.fsPath)))].sort();
  if (!dirs.length) { vscode.window.showInformationMessage('No .prep/<ticket> folders in this workspace.'); return null; }
  const choice = await vscode.window.showQuickPick(
    dirs.map((d) => ({ label: path.basename(d), description: vscode.workspace.asRelativePath(path.dirname(path.dirname(d))), d })),
    { placeHolder: 'Ticket to review' });
  return choice ? choice.d : null;
}

// ── Queues ───────────────────────────────────────────────────────────────────

/** Unconfirmed facts, in order. */
function factQueue() {
  if (!ticket || !ticket.peek.ok) return [];
  const t = ticket;
  return /** @type {import('./prep').PeekOk} */ (t.peek).unconfirmed.map((id) => t.facts.get(id)).filter(Boolean);
}

/** Open questions: questions.md first, then grilling.md, each in number order. */
function questionQueue() {
  if (!ticket || !ticket.peek.ok) return [];
  const t = ticket;
  return /** @type {import('./prep').PeekOk} */ (t.peek).open.map((id) => t.questions.get(id)).filter(Boolean);
}

// ── Actions ──────────────────────────────────────────────────────────────────

async function onMessage(msg) {
  if (!dir || !ticket) return;
  if (msg.type === 'tab' || msg.type === 'nav') {
    if (msg.type === 'tab') tab = msg.tab;
    else {
      const n = (tab === 'facts' ? factQueue() : questionQueue()).length;
      at[tab] = Math.max(0, Math.min(n - 1, at[tab] + msg.delta));
    }
    render();
    return;
  }
  if (busy) return;
  busy = true;
  try {
    switch (msg.type) {
      case 'confirm':
        await prep.tick(dir, msg.id);
        if (msg.comment.trim()) await prep.addNote(dir, 'COMMENT', msg.id, msg.comment);
        break; // the fact leaves the queue, so the same index shows the next one
      case 'correct':
        if (!msg.text.trim()) break;
        await prep.addNote(dir, 'CORRECTION', msg.id, msg.text);
        break;
      case 'answer': {
        const q = ticket.questions.get(msg.id);
        if (!q || !msg.text.trim()) break;
        await prep.answer(q, msg.text);
        at.questions++; // an answered question stays open until it is recorded
        break;
      }
    }
  } catch (e) {
    vscode.window.showErrorMessage(`Prep: ${e instanceof Error ? e.message : e}`);
  } finally {
    busy = false;
  }
  html = ''; // re-enable the buttons the click disabled, even if nothing changed
  await refresh();
}

// ── Rendering ────────────────────────────────────────────────────────────────

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const inline = (s) => esc(s).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>').replace(/`([^`]+)`/g, '<code>$1</code>');

/** Just enough markdown for prep.sh's questions: paragraphs, "- " lists, bold, code. */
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

function factCard(f, i, n) {
  return `
    ${nav(i, n)}
    <div class="card">
      <div class="id">${esc(f.id)}</div>
      <div class="text">${inline(f.text)}</div>
      <label for="comment">Comment (optional, saved with the tick)</label>
      <textarea id="comment" rows="2" data-draft="${esc(f.id)}:comment"></textarea>
      <div class="row"><button data-act="confirm" data-id="${esc(f.id)}">✓ Confirm</button></div>
      <label for="correction">Correction</label>
      <textarea id="correction" rows="2" data-draft="${esc(f.id)}:correction"></textarea>
      <div class="row">
        <button data-act="correct" data-id="${esc(f.id)}">Send correction</button>
        <button class="secondary" data-act="factOos" data-id="${esc(f.id)}">Out of scope</button>
      </div>
    </div>`;
}

function questionCard(q, i, n) {
  const answered = q.answer.length > 0;
  return `
    ${nav(i, n)}
    <div class="card">
      <div class="id">${esc(q.id)}${answered ? ' <span class="badge">answered, not yet recorded</span>' : ''}</div>
      <div class="title">${inline(q.title)}</div>
      <div class="body">${md(q.body)}</div>
      ${q.rec.length ? `<div class="rec">➡️ ${md(q.rec)}</div>` : ''}
      <label for="answer">Answer</label>
      <textarea id="answer" rows="4" data-draft="${esc(q.id)}:answer">${esc(q.answer.join('\n'))}</textarea>
      <div class="row">
        <button data-act="answer" data-id="${esc(q.id)}">Save answer</button>
        <button class="secondary" data-act="acceptRec">Use recommendation</button>
        <button class="secondary" data-act="quick" data-text="pm question" data-id="${esc(q.id)}">PM question</button>
        <button class="secondary" data-act="quick" data-text="out of scope" data-id="${esc(q.id)}">Out of scope</button>
      </div>
      <textarea id="rec" hidden>${esc(q.rec.filter((l) => l.trim()).join('\n'))}</textarea>
    </div>`;
}

function nav(i, n) {
  return `<div class="nav">
      <button class="secondary" data-act="nav" data-delta="-1" ${i <= 0 ? 'disabled' : ''}>‹ Prev</button>
      <span>${i + 1} / ${n}</span>
      <button class="secondary" data-act="nav" data-delta="1" ${i >= n - 1 ? 'disabled' : ''}>Next ›</button>
    </div>`;
}

function render() {
  if (!panel || !ticket) return;
  const p = ticket.peek;
  let main;
  const facts = factQueue();
  const questions = questionQueue();
  if (!p.ok) {
    main = `<div class="error"><strong>prep.sh --peek failed.</strong><pre>${esc(p.error)}</pre>
      Check the <code>factPrep.bashPath</code> and <code>factPrep.scriptPath</code> settings.</div>`;
  } else if (tab === 'facts') {
    at.facts = Math.max(0, Math.min(at.facts, facts.length - 1));
    main = facts.length ? factCard(facts[at.facts], at.facts, facts.length) : '<p class="empty">No unconfirmed facts.</p>';
  } else {
    if (!started) {
      started = true;
      const first = questions.findIndex((q) => !q.answer.length);
      at.questions = first < 0 ? 0 : first;
    }
    at.questions = Math.max(0, Math.min(at.questions, questions.length - 1));
    const unconfirmed = p.unconfirmed.length;
    const warn = unconfirmed ? `<p class="warn">${unconfirmed} fact${unconfirmed === 1 ? '' : 's'} unconfirmed</p>` : '';
    main = warn + (questions.length ? questionCard(questions[at.questions], at.questions, questions.length) : '<p class="empty">No open questions.</p>');
  }
  const record = p.ok && p.toRecord.length
    ? `<h3>To record</h3><pre class="record">${esc(p.toRecord.join('\n'))}</pre>` : '';
  const page = `<!DOCTYPE html>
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
  .badge { font-weight: normal; font-size: 0.85em; color: var(--vscode-descriptionForeground); }
  label { display: block; margin-top: 10px; color: var(--vscode-descriptionForeground); }
  textarea { width: 100%; box-sizing: border-box; font-family: inherit; font-size: inherit;
    color: var(--vscode-input-foreground); background: var(--vscode-input-background); border: 1px solid var(--vscode-input-border, transparent); }
  .row { display: flex; gap: 6px; margin-top: 6px; flex-wrap: wrap; }
  button { color: var(--vscode-button-foreground); background: var(--vscode-button-background); border: none; padding: 4px 10px; cursor: pointer; }
  button.secondary { color: var(--vscode-button-secondaryForeground); background: var(--vscode-button-secondaryBackground); }
  button:disabled { opacity: 0.4; cursor: default; }
  .warn { color: var(--vscode-editorWarning-foreground); }
  .empty { color: var(--vscode-descriptionForeground); }
  .record { white-space: pre-wrap; background: var(--vscode-textCodeBlock-background); padding: 8px; }
  .error pre { white-space: pre-wrap; }
</style></head>
<body>
  <div class="tabs">
    <button class="${tab === 'facts' ? 'on' : 'secondary'}" data-act="tab" data-tab="facts">Facts (${facts.length})</button>
    <button class="${tab === 'questions' ? 'on' : 'secondary'}" data-act="tab" data-tab="questions">Questions (${questions.length})</button>
  </div>
  <div class="status">${p.ok ? esc(p.status || 'Nothing written for this ticket yet.') : ''}</div>
  ${main}
  ${record}
<script nonce="${nonce}">
  const vscode = acquireVsCodeApi();
  const val = (id) => { const el = document.getElementById(id); return el ? el.value : ''; };

  // The panel re-renders whenever a .prep file changes, which can be while
  // you type. Drafts are kept per item and field, and dropped once sent.
  const drafts = (vscode.getState() || {}).drafts || {};
  const keep = () => vscode.setState({ drafts });
  for (const t of document.querySelectorAll('textarea[data-draft]')) {
    if (drafts[t.dataset.draft] !== undefined) t.value = drafts[t.dataset.draft];
    t.addEventListener('input', () => { drafts[t.dataset.draft] = t.value; keep(); });
  }
  const sent = (id) => {
    for (const k of Object.keys(drafts)) if (k.startsWith(id + ':')) delete drafts[k];
    keep();
  };

  document.body.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-act]');
    if (!b || b.disabled) return;
    const id = b.dataset.id;
    if (id && b.dataset.act !== 'acceptRec') {
      sent(id);
      // One edit at a time; the re-render after it enables them again.
      for (const x of document.querySelectorAll('button')) x.disabled = true;
    }
    switch (b.dataset.act) {
      case 'tab': return vscode.postMessage({ type: 'tab', tab: b.dataset.tab });
      case 'nav': return vscode.postMessage({ type: 'nav', delta: Number(b.dataset.delta) });
      case 'confirm': return vscode.postMessage({ type: 'confirm', id, comment: val('comment') });
      case 'correct': return vscode.postMessage({ type: 'correct', id, text: val('correction') });
      case 'factOos': return vscode.postMessage({ type: 'correct', id, text: 'out of scope' });
      case 'answer': return vscode.postMessage({ type: 'answer', id, text: val('answer') });
      case 'quick': return vscode.postMessage({ type: 'answer', id, text: b.dataset.text });
      case 'acceptRec': {
        const a = document.getElementById('answer');
        a.value = document.getElementById('rec').value;
        drafts[a.dataset.draft] = a.value;
        keep();
        a.focus();
        return;
      }
    }
  });
</script>
</body></html>`;
  // Re-rendering resets focus and the caret, so skip it when nothing changed.
  if (page === html) return;
  html = page;
  panel.webview.html = page;
}

function deactivate() {}

module.exports = { activate, deactivate };
