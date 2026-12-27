#!/usr/bin/env node
// prep-run.js: the `claude-fact-prep` command. Works out what a topic needs next, does
// that, and waits for the user's answers.
//
//   claude-fact-prep [folder] [--grill] [--fresh | --resume] [--model <name>] [--effort <level>] [--docs]
//
// This is a thin layer. prep.js, beside this file, is the one place that
// decides what is open, unconfirmed or still to record; this file asks it with
// --peek and calls `claude -p` only when there is something new to send.
//
// The first case that applies wins:
//   1. another run of this topic is going: say so
//   2. verify.md exists: show the status
//   3. the last round was interrupted: resume it
//   4. --grill, and grilling hasn't started: warn, then start it
//   5. something is newly answered: run a round
//   6. new topic: start fact-prep
//   7. nothing new: say what is open, or what comes next
//
// After a round it waits: the user answers in the files and presses Enter, and
// the next round goes to the same session, which still has its context and its
// cache. Stopped or killed, the same command goes on in that session. Without a
// terminal there is nobody to wait for, so it stops after one round.
//
// <topic>/.prep-state.json, which only this file writes:
//   stage     'fact-prep' or 'grilling'
//   models    { <stage>: name }, when --model chose one
//   efforts   { <stage>: level }, when --effort chose one
//   sessions  { <stage>: { id, cost } }, cost being the session's total so far
//   round     { stage, docs }, while a round is going or was interrupted
//   sent      "To record:" lines the model has seen and left unrecorded
//   cwd       the working folder: where the topic's first session was started
//   cost      the topic's estimated total, in dollars
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const cp = require('child_process');
const crypto = require('crypto');

class Stop extends Error {
  constructor(message, code = 1) { super(message); this.code = code; }
}
const stop = (message, code) => { throw new Stop(message, code); };
const say = (s) => process.stdout.write(`${s}\n`);

const USAGE = `usage: claude-fact-prep [folder] [--grill] [--fresh | --resume] [--model <name>] [--effort <level>] [--docs]
  folder            the topic folder; the current folder if left out
  --grill           start grilling
  --fresh           start a new session for this run
  --resume          resume the stage's last session (the default), or stop if there is none
  --model <name>    use this model for the stage, now and in later runs
  --effort <level>  low, medium, high, xhigh or max, for the stage, now and in later runs
  --docs            let grilling also update CONTEXT.md and ADRs`;

const MODELS = { 'fact-prep': 'haiku', grilling: 'sonnet' };
// Haiku's own default, medium, is too low for fact-prep. '' leaves it to claude.
const EFFORTS = { 'fact-prep': 'high', grilling: '' };
const LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'];
// As it was called, not where a symlink leads: the other skills sit beside that.
const HERE = path.dirname(require.main === module ? path.resolve(process.argv[1]) : __filename);
const SCRIPT = path.join(HERE, 'prep.js');
const isFile = (f) => { try { return fs.statSync(f).isFile(); } catch { return false; } };
const isDir = (f) => { try { return fs.statSync(f).isDirectory(); } catch { return false; } };
const slashes = (p) => p.replace(/\\/g, '/');

// ── Arguments ────────────────────────────────────────────────────────────────

function parseArgs(argv) {
  const o = { folder: '', grill: false, fresh: false, resume: false, docs: false, model: '', effort: '' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--help' || a === '-h') stop(USAGE, 0);
    if (a === '--model' || a.startsWith('--model=')) {
      o.model = a === '--model' ? argv[++i] || '' : a.slice('--model='.length);
      if (!o.model || o.model.startsWith('-')) stop(`--model needs a name\n${USAGE}`);
    } else if (a === '--effort' || a.startsWith('--effort=')) {
      o.effort = a === '--effort' ? argv[++i] || '' : a.slice('--effort='.length);
      if (!LEVELS.includes(o.effort)) stop(`--effort needs one of: ${LEVELS.join(', ')}\n${USAGE}`);
    } else if (/^--(grill|fresh|resume|docs)$/.test(a)) o[a.slice(2)] = true;
    else if (a.startsWith('-')) stop(`unknown flag ${a}\n${USAGE}`);
    else if (o.folder) stop(`one topic folder at a time, got ${o.folder} and ${a}\n${USAGE}`);
    else o.folder = a;
  }
  if (o.fresh && o.resume) stop('--fresh and --resume contradict each other; pick one');
  return o;
}

/** Text piped in, or ''. A terminal, or /dev/null, gives none. */
function pipedText() {
  if (process.stdin.isTTY) return '';
  try {
    const s = fs.fstatSync(0);
    if (s.isCharacterDevice()) return '';
    return fs.readFileSync(0, 'utf8').replace(/^\uFEFF/, '').replace(/\r/g, '');
  } catch { return ''; }
}

// ── State ────────────────────────────────────────────────────────────────────

const stateFile = (dir) => path.join(dir, '.prep-state.json');

function loadState(dir) {
  const file = stateFile(dir);
  if (!isFile(file)) return null;
  try {
    const s = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (s && typeof s === 'object' && MODELS[s.stage]) {
      return { ...s, models: s.models || {}, efforts: s.efforts || {}, sessions: s.sessions || {}, sent: s.sent || [], cost: Number(s.cost) || 0 };
    }
  } catch { /* reported below */ }
  return stop(`${file} can't be read. Fix it, or delete it to forget this topic's sessions and cost; your answers aren't in it`);
}

function saveState(dir, state) {
  const tmp = `${stateFile(dir)}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`);
  fs.renameSync(tmp, stateFile(dir));
}

// ── One run at a time ────────────────────────────────────────────────────────
// <topic>/.prep-run.lock names the run and its claude. It is touched every few
// seconds, so a run that died, here or on another machine, stops counting.

const RUN_STALE_MS = 30000;
const alive = (pid) => {
  if (!pid) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
};

/** Takes the run lock, or returns null when another run holds it. */
function lockRun(dir) {
  const file = path.join(dir, '.prep-run.lock');
  const text = (child) => JSON.stringify({ host: os.hostname(), pid: process.pid, child });
  for (let tries = 0; ; tries++) {
    try { fs.writeFileSync(file, text(0), { flag: 'wx' }); break; } catch (e) { if (e.code !== 'EEXIST') throw e; }
    let held = tries < 5;
    try {
      const fresh = Date.now() - fs.statSync(file).mtimeMs < RUN_STALE_MS;
      let who = null;
      try { who = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* being written */ }
      held = fresh && (!who || who.host !== os.hostname() || alive(who.pid) || alive(who.child));
    } catch { continue; } // released meanwhile
    if (held) return null;
    try { fs.unlinkSync(file); } catch { /* someone else took it over */ }
  }
  const beat = setInterval(() => { try { const t = new Date(); fs.utimesSync(file, t, t); } catch { /* gone */ } }, 5000);
  beat.unref();
  return {
    child: (pid) => { try { fs.writeFileSync(file, text(pid)); } catch { /* gone */ } },
    release: () => { clearInterval(beat); try { fs.unlinkSync(file); } catch { /* gone */ } },
  };
}

// ── prep.js ──────────────────────────────────────────────────────────────────

/** Runs prep.js without input: with peek, nothing is written. */
function status(dir, peek) {
  const r = cp.spawnSync(process.execPath, [SCRIPT, ...(peek ? ['--peek'] : []), dir],
    { input: '', encoding: 'utf8', windowsHide: true });
  if (r.error) throw r.error;
  if (r.status !== 0) stop(r.stderr.trim() || `prep.js failed with exit code ${r.status}`);
  const all = r.stdout.split('\n').filter((l) => l !== '');
  const rules = all.indexOf('How to record:'); // for a model, not for the user
  const lines = rules < 0 ? all : all.slice(0, rules);
  const cut = (at) => (at < 0 ? lines.length : at);
  const unclear = cut(lines.findIndex((l) => l.startsWith('PM reply unclear')));
  const record = Math.min(unclear, cut(lines.indexOf('To record:')));
  const line = lines.slice(0, record).find((l) => l.startsWith('Open: ')) || '';
  return {
    line: line.replace(/\s*Next: [^.]*\.$/, ''),
    notes: lines.slice(0, record).filter((l) => l !== line),
    record: lines.slice(record + 1, unclear),
    unclear: lines.slice(unclear),
    // Any open question, one waiting on PM, or a fact without a tick.
    unfinished: line !== '' && !/^Open: none\. Next:/.test(line),
  };
}

// ── claude ───────────────────────────────────────────────────────────────────

/**
 * How to start claude without a shell, so no argument needs quoting. On
 * Windows it can be an npm command script, which Node won't start directly;
 * the program that script runs is started instead.
 * @returns {{ file: string, args: string[] }}
 */
function findClaude(env = process.env, platform = process.platform) {
  const win = platform === 'win32';
  const key = Object.keys(env).find((k) => k.toUpperCase() === 'PATH') || 'PATH';
  for (const dir of (env[key] || '').split(win ? ';' : ':').filter(Boolean)) {
    for (const name of win ? ['claude.exe', 'claude.cmd'] : ['claude']) {
      const file = path.join(dir.replace(/^"(.*)"$/, '$1'), name);
      if (!isFile(file)) continue;
      if (!name.endsWith('.cmd')) {
        try { if (!win) fs.accessSync(file, fs.constants.X_OK); } catch { continue; }
        return { file, args: [] };
      }
      const targets = [...fs.readFileSync(file, 'utf8').matchAll(/%(?:~dp0|dp0%)\\?([^"%\r\n]+\.(?:c?js|mjs|exe))/gi)]
        .map((m) => path.join(dir, ...m[1].split('\\'))).filter((f) => !/[\\/]node\.exe$/i.test(f) && isFile(f));
      const target = targets[targets.length - 1];
      if (!target) stop(`can't tell what ${file} runs. Install Claude Code with its own installer, which gives a claude.exe`);
      return /\.exe$/i.test(target) ? { file: target, args: [] } : { file: process.execPath, args: [target] };
    }
  }
  return stop('claude is not on the PATH. Install Claude Code, or open a new terminal if you just did');
}

/** An installed skill's folder: beside this one, else in ~/.claude/skills. */
function skillDir(name) {
  const found = [path.dirname(HERE), path.join(os.homedir(), '.claude', 'skills')]
    .map((d) => path.join(d, name)).find((d) => isFile(path.join(d, 'SKILL.md')));
  return found || stop(`the ${name} skill isn't installed beside ${HERE} or in ~/.claude/skills`);
}

/** prep.js as the model should call it: with ~ when it's under the home folder. */
function scriptForModel() {
  const home = os.homedir() + path.sep;
  const p = SCRIPT.startsWith(home) ? `~/${slashes(SCRIPT.slice(home.length))}` : slashes(SCRIPT);
  // A quoted ~ wouldn't expand, so a path with a space is given in full.
  return /\s/.test(p) ? `"${slashes(SCRIPT)}"` : p;
}

/** An absolute path as a permission rule writes it: //Users/me, //c/Users/me. */
const rulePath = (p) => `/${slashes(p).replace(/^([A-Za-z]):/, (_, d) => `/${d.toLowerCase()}`)}`;

/**
 * The settings claude runs with. The user's own are kept out, because their
 * allow rules would widen the list. What signs claude in is carried over, and
 * so are their deny rules, which can only narrow it.
 */
function settings() {
  let own = {};
  const file = path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'settings.json');
  if (isFile(file)) {
    try { own = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); } catch (e) { stop(`${file} can't be read: ${e.message}`); }
  }
  const out = { disableBundledSkills: true };
  for (const k of ['apiKeyHelper', 'awsAuthRefresh', 'awsCredentialExport', 'gcpAuthRefresh', 'otelHeadersHelper']) {
    if (own[k] !== undefined) out[k] = own[k];
  }
  if (own.env) {
    out.env = { ...own.env };
    delete out.env.CLAUDE_CODE_PLUGIN_DIRS; // plugins can bring hooks and permissions
  }
  if (own.permissions && Array.isArray(own.permissions.deny)) out.permissions = { deny: own.permissions.deny };
  return out;
}

const WARNINGS = { contradiction: 'contradiction', unplaced: 'answer not placed', refusal: 'prep.js refused' };
const MORE = {
  type: 'boolean',
  description: 'Would you have more questions if the user accepted every recommendation that is still open?',
};
/** What the model returns. Only grilling says whether more questions would follow. */
const resultSchema = (stage) => ({
  type: 'object',
  additionalProperties: false,
  required: [...(stage === 'grilling' ? ['more_questions'] : []), 'warnings'],
  properties: {
    ...(stage === 'grilling' ? { more_questions: MORE } : {}),
    warnings: {
      type: 'array',
      description: 'Empty means: nothing beyond the files. Otherwise only what the user must read before answering.',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['kind', 'text'],
        properties: {
          kind: {
            type: 'string',
            enum: Object.keys(WARNINGS),
            description: 'contradiction: two of the user\'s answers contradict each other. unplaced: an answer you could not place. refusal: prep.js refused and you could not fix it.',
          },
          text: { type: 'string', description: 'One sentence, naming the items by number.' },
        },
      },
    },
  },
});

const LOOKUP = {
  lookup: {
    description: 'Looks up one fact in the code, after the user picked a lookup.',
    prompt: 'Find what you are asked for in the code. Return only what the answer rests on: file:line and a short excerpt, never whole files. If it is not there, say where you searched.',
    model: 'sonnet',
    tools: ['Read', 'Grep', 'Glob'],
  },
};
// Every agent type Claude Code brings along; allowing one doesn't refuse the rest.
const OTHER_AGENTS = ['claude', 'claude-code-guide', 'Explore', 'general-purpose', 'Plan', 'statusline-setup', 'web-fetch'];

function claudeArgs({ stage, docs, model, effort, session, resume, dir, settingsFile }) {
  const skills = [stage, ...(docs ? ['grill-with-docs', 'domain-modeling'] : [])].map(skillDir);
  const script = scriptForModel();
  const spellings = [...new Set([script, slashes(SCRIPT), `"${slashes(SCRIPT)}"`])];
  const tools = ['Read', 'Grep', 'Glob', 'Bash', 'Skill'];
  const allow = ['Read', 'Grep', 'Glob', 'Skill', ...spellings.map((s) => `Bash(node ${s}:*)`)];
  // --reply writes as the user, from what they say in chat; nobody chats here.
  const deny = ['Bash(git:*)', ...spellings.map((s) => `Bash(node ${s} --reply:*)`), ...[...new Set([SCRIPT, fs.realpathSync(SCRIPT)])].map((p) => `Read(${rulePath(p)})`)];
  if (stage === 'grilling') {
    tools.push('Task');
    allow.push('Task(lookup)');
    deny.push(...OTHER_AGENTS.map((a) => `Task(${a})`));
  }
  if (docs) {
    tools.push('Edit', 'Write');
    allow.push('Edit(**/CONTEXT.md)', 'Edit(**/docs/adr/**)');
    // On a disk that ignores case, the topic's context.md would pass for CONTEXT.md.
    deny.push(`Edit(${rulePath(path.join(dir, 'context.md'))})`);
  }
  return [
    '-p', '--output-format', 'stream-json', '--verbose',
    '--model', model,
    ...(effort ? ['--effort', effort] : []),
    resume ? '--resume' : '--session-id', session,
    '--setting-sources', '', '--settings', settingsFile, '--strict-mcp-config',
    '--permission-mode', 'dontAsk',
    '--tools', tools.join(','),
    '--allowedTools', ...allow,
    '--disallowedTools', ...deny,
    ...skills.flatMap((d) => ['--plugin-dir', d]),
    ...(stage === 'grilling' ? ['--agents', JSON.stringify(LOOKUP)] : []),
    '--json-schema', JSON.stringify(resultSchema(stage)),
  ];
}

/** The rules that only hold when this command runs a skill, not when a user does. */
const headlessRules = (stage) => ['Nobody can answer in chat, so:',
  '- Return the structured result instead of a message. An empty warnings list is normal.',
  '- What you would ask the user in chat goes through the script, as a question. If it is about one of their answers, it is a warning.',
  '- Use Bash only to run the script, as a call of its own. Read and search with Read, Grep and Glob.',
  '- When a command is refused, only that command is: the script still works, so run it and finish the round. If the refused command would have settled something, ask it as a question.',
  '- Leave files starting with a dot alone; this command keeps its notes there.',
  ...(stage === 'grilling' ? ['- The Sonnet lookup is the `lookup` agent; no other agent is available.'] : []),
].join('\n');

/** What to tell the model. */
function promptFor({ stage, docs, resume, kind, dir, cwd }) {
  const topic = slashes(dir);
  const skill = docs ? 'grill-with-docs' : stage;
  const parts = [];
  if (!resume) parts.push(`/${skill}:${skill} Headless run.`);
  else parts.push('Headless run.', ...(docs ? ['Also keep the docs up to date, with the domain-modeling:domain-modeling skill.'] : []));
  if (!resume) parts.push(headlessRules(stage));
  parts.push(`Topic folder: ${topic}`);
  parts.push(`Script: node ${scriptForModel()} (use this path wherever a skill names prep.js)`);
  // The user's CLAUDE.md is kept out of these runs; this is the topics' own version.
  const shared = path.join(path.dirname(dir), 'prep-context.md');
  if (!resume && isFile(shared)) parts.push(`Before anything else, read ${slashes(shared)}. Its paths are relative to ${slashes(cwd)}.`);
  const hasFacts = isFile(path.join(dir, 'facts.md'));
  const record = 'Run the script with < /dev/null first, and record everything it lists under "To record:" in your next call.';
  if (kind === 'interrupted') parts.push(`The last run was interrupted, and may have recorded part of its round. ${record} Then finish the round.`);
  if (kind === 'answers') parts.push(`The user has answered. ${record}`);
  if (!resume && hasFacts) parts.push('Start from facts.md.');
  if (!resume && isFile(path.join(dir, 'context.md')) && (!hasFacts || stage === 'fact-prep')) {
    parts.push(`${hasFacts ? 'The topic is described in' : 'New topic: start from'} ${topic}/context.md. Its paths are relative to ${slashes(cwd)}.`);
  }
  return parts.join('\n');
}

/** One short line for a tool call. */
function describe(name, input, cwd) {
  const rel = (p) => {
    const r = path.relative(cwd, String(p || ''));
    return p && !r.startsWith('..') && !path.isAbsolute(r) ? slashes(r) || '.' : slashes(String(p || ''));
  };
  switch (name) {
    case 'Read': return `Read ${rel(input.file_path)}${input.offset ? `:${input.offset}` : ''}`;
    case 'Grep': return `Search "${input.pattern}"${input.path ? ` in ${rel(input.path)}` : ''}`;
    case 'Glob': return `Find ${input.pattern}${input.path ? ` in ${rel(input.path)}` : ''}`;
    case 'Edit': case 'Write': return `${name} ${rel(input.file_path)}`;
    case 'Skill': return `Skill ${input.skill}`;
    case 'Agent': case 'Task': return `Agent ${input.subagent_type || ''}: ${input.description || ''}`;
    case 'Bash': {
      const lines = String(input.command || '').split('\n');
      if (!/^node\s+\S.*prep\.js/.test(lines[0])) return `Run ${lines[0]}`;
      const sections = lines.filter((l) => /^@[a-z]+$/.test(l));
      return sections.length ? `prep.js ${sections.join(' ')}` : 'prep.js status';
    }
    default: return name;
  }
}

function short(s, indent = '') {
  const width = Math.max(40, Math.min(process.stdout.columns || 120, 160)) - indent.length - 1;
  const line = s.replace(/\s+/g, ' ').trim();
  return indent + (line.length > width ? `${line.slice(0, width - 1)}…` : line);
}

/**
 * Runs claude and prints a line per tool call. Resolves with its final result
 * event (or null), whether prep.js ran, and whatever it printed that wasn't an event.
 */
function callClaude(args, prompt, cwd, run) {
  const { file, args: first } = findClaude();
  return new Promise((resolve, reject) => {
    const child = cp.spawn(file, [...first, ...args], { cwd, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    let result = null;
    let noise = '';
    const calls = new Map(); // tool call id -> its line
    const refused = new Set();
    let recorded = false; // did a prep.js call succeed?
    const refuse = (id, line) => {
      if (refused.has(id)) return;
      refused.add(id);
      say(short(`Refused: ${line}`, '  '));
    };
    const onEvent = (e) => {
      if (e.type === 'result') {
        result = e;
        for (const d of e.permission_denials || []) refuse(d.tool_use_id, describe(d.tool_name, d.tool_input || {}, cwd));
        return;
      }
      if (e.type === 'system' && e.subtype === 'permission_denied') {
        refuse(e.tool_use_id, calls.get(e.tool_use_id) || e.tool_name);
        return;
      }
      const content = e.message && Array.isArray(e.message.content) ? e.message.content : [];
      for (const c of content) {
        if (e.type === 'assistant' && c.type === 'tool_use' && c.name !== 'StructuredOutput') {
          const line = describe(c.name, c.input || {}, cwd);
          calls.set(c.id, line);
          say(short(line, e.parent_tool_use_id ? '    ' : '  '));
        }
        if (e.type === 'user' && c.type === 'tool_result' && !c.is_error
            && /^prep\.js /.test(calls.get(c.tool_use_id) || '')) recorded = true;
        // A refused agent type or file comes back only as the call's own error.
        if (e.type === 'user' && c.type === 'tool_result' && c.is_error
            && /denied by (your )?permission/.test(JSON.stringify(c.content))) {
          refuse(c.tool_use_id, calls.get(c.tool_use_id) || 'a tool call');
        }
      }
    };
    let buf = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (d) => {
      buf += d;
      const lines = buf.split('\n');
      buf = lines.pop();
      for (const l of lines) take(l);
    });
    const take = (l) => {
      if (!l.trim()) return;
      let e;
      try { e = JSON.parse(l); } catch { noise += `${l}\n`; return; }
      if (e && typeof e === 'object') onEvent(e);
    };
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (d) => { noise += d; });
    child.stdin.on('error', () => { /* it exited before reading; its error says why */ });
    child.stdin.end(prompt);
    // Closing the terminal or Ctrl+C ends claude too. The round stays marked,
    // so the next run picks it up.
    const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'];
    let stopped = false;
    const onSignal = () => { stopped = true; child.kill(); };
    for (const s of signals) process.on(s, onSignal);
    const off = () => { for (const s of signals) process.off(s, onSignal); };
    child.on('spawn', () => run.child(child.pid));
    child.on('error', (e) => { off(); reject(e); });
    child.on('close', (code) => { off(); take(buf); resolve({ code, result, noise: noise.trim(), stopped, recorded }); });
  });
}

// ── A round ──────────────────────────────────────────────────────────────────

const dollars = (n) => `$${n.toFixed(n < 0.1 ? 3 : 2)}`;

/** Checks the model's result; null when it's missing or malformed. */
function readResult(result, stage) {
  const r = result && result.structured_output;
  if (!r || (stage === 'grilling' && typeof r.more_questions !== 'boolean') || !Array.isArray(r.warnings)) return null;
  return r.warnings.every((w) => w && WARNINGS[w.kind] && typeof w.text === 'string') ? r : null;
}

/** Every ANSWER block in the topic's question files: id -> text, '' when it's empty. */
function answerBlocks(dir) {
  const blocks = new Map();
  for (const name of ['questions.md', 'grilling.md', 'verify.md']) {
    const file = path.join(dir, name);
    if (!isFile(file)) continue;
    let id = '';
    for (const l of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
      const m = /^ANSWER ([QGV][0-9]+):(.*)$/.exec(l);
      if (m) { id = m[1]; blocks.set(id, m[2].trim()); }
      else if (l.startsWith('❓ ') || /^---[ \t]*$/.test(l) || l.startsWith('### ')) id = '';
      else if (id && l.trim()) blocks.set(id, `${blocks.get(id)}\n${l.trim()}`.trim());
    }
  }
  return blocks;
}

/** The facts that close a question, by number. For a replaced fact, the one that replaced it. */
function closedBy(dir, id) {
  const file = path.join(dir, 'facts.md');
  const facts = new Map();
  for (const l of isFile(file) ? fs.readFileSync(file, 'utf8').split(/\r?\n/) : []) {
    const m = /^- \[[ xX]\] (?:~~)?\*\*(F[0-9]+)\*\* /.exec(l);
    if (m) facts.set(m[1], l);
  }
  const current = (f) => {
    const by = /~~ replaced by (F[0-9]+)$/.exec(facts.get(f) || '');
    return by ? current(by[1]) : f;
  };
  return [...new Set([...facts.keys()].filter((f) => facts.get(f).includes(`(${id})`)).map(current))];
}

/** The question that asks this one again, by number, or ''. */
function askedAgain(dir, id) {
  for (const name of ['questions.md', 'grilling.md', 'verify.md']) {
    const file = path.join(dir, name);
    for (const l of isFile(file) ? fs.readFileSync(file, 'utf8').split(/\r?\n/) : []) {
      const m = /^❓ \*\*([QGV][0-9]+)\*\* - \*\*(.*?)\*\*:/.exec(l);
      if (m && m[2].endsWith(`(replaces ${id})`)) return m[1];
    }
  }
  return '';
}

/**
 * Names the answers the user changed while the model was working, on questions
 * a fact now closes: prep.js no longer lists those, so nobody would act on them.
 */
function reportChangedAnswers(dir, given) {
  const now = answerBlocks(dir);
  const oos = path.join(dir, 'out-of-scope.md');
  const ruledOut = isFile(oos) ? fs.readFileSync(oos, 'utf8').split(/\r?\n/) : [];
  for (const id of new Set([...given.keys(), ...now.keys()])) {
    if ((given.get(id) || '') === (now.get(id) || '')) continue;
    if (ruledOut.some((l) => `${l} `.startsWith(`#${path.basename(dir)} ${id} `))) continue;
    const facts = closedBy(dir, id);
    const again = askedAgain(dir, id);
    if (again) say(`You changed the answer to ${id} during this round, but it was asked again as ${again}. Answer that one.`);
    if (again || !facts.length) continue;
    say(`You changed the answer to ${id} during this round, but ${facts.join(' and ')} already closed it and may rest on the old answer. If so, correct ${facts.join(' or ')}.`);
  }
}

const hasSession = (state) => Object.keys(state.sessions).length > 0;

/**
 * The first session fixes the working folder, and claude can only resume it
 * from there. Stops if that would be the topic folder itself or one below it.
 */
function checkWorkingFolder(dir, state) {
  if (hasSession(state)) return;
  const rel = path.relative(fs.realpathSync.native(dir), fs.realpathSync.native(state.cwd));
  if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return;
  stop(`The first session can't start from inside the topic folder: where it starts becomes the topic's working folder.
Run this again from the folder the topic's paths are relative to, usually the project's root: claude-fact-prep <path to ${path.basename(dir)}>`);
}

/** Calls the model once and reports. kind: 'new', 'answers' or 'interrupted'. */
async function round(ctx, { stage, resume, kind, docs, before }) {
  const { dir, state, run } = ctx;
  checkWorkingFolder(dir, state);
  const first = !hasSession(state);
  const cwd = isDir(state.cwd) ? state.cwd : process.cwd();
  if (cwd !== state.cwd) say(`The working folder ${state.cwd} doesn't exist here; using ${cwd}.`);
  const last = state.sessions[stage];
  const session = resume ? last.id : crypto.randomUUID();
  const model = state.models[stage] || MODELS[stage];
  const effort = state.efforts[stage] || EFFORTS[stage];

  const settingsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'prep-'));
  const settingsFile = path.join(settingsDir, 'settings.json');
  let done;
  const given = answerBlocks(dir);
  // prep.js files a PM's answer during the round; the user didn't change that one.
  for (const l of before.record) {
    const m = /^([QGV][0-9]+) ANSWER: (.* \(PM: .*\))$/.exec(l);
    if (m) given.set(m[1], m[2]);
  }
  const undo = JSON.stringify(state);
  try {
    fs.writeFileSync(settingsFile, JSON.stringify(settings()), { mode: 0o600 });
    const args = claudeArgs({ stage, docs, model, effort, session, resume, dir, settingsFile });
    findClaude(); // before the round is marked, so a missing claude isn't an interruption
    // Saved first: the session can be found even if this process is killed.
    state.stage = stage;
    state.sessions[stage] = resume ? last : { id: session, cost: 0 };
    state.round = { stage, docs };
    saveState(dir, state);
    say(`${stage === 'grilling' ? 'Grilling' : 'Fact-prep'}, ${model}, ${effort ? `${effort} effort, ` : ''}${resume ? 'resumed' : 'new'} session`);
    if (first) say(`Working folder: ${cwd}`);
    done = await callClaude(args, promptFor({ stage, docs, resume, kind, dir, cwd }), cwd, run);
  } finally {
    fs.rmSync(settingsDir, { recursive: true, force: true });
  }

  const { result, noise, code, stopped, recorded } = done;
  const errors = (result && result.errors) || [];
  if (resume && /No conversation found/i.test(`${noise}\n${errors.join('\n')}`)) {
    // Nothing ran, so nothing was interrupted by this run.
    Object.assign(state, { round: null }, JSON.parse(undo));
    saveState(dir, state);
    stop(`The last ${stage} session can't be resumed: it isn't on this machine, was started from another folder, or Claude Code has cleaned it up. To go on in a new session, run the same command with --fresh`);
  }

  // A resumed session reports its total so far, not this run's share.
  let spent = null;
  if (result && typeof result.total_cost_usd === 'number') {
    const total = result.total_cost_usd;
    const known = state.sessions[stage].cost || 0;
    spent = total >= known ? total - known : total;
    state.sessions[stage].cost = total;
    state.cost += spent;
    saveState(dir, state);
  }
  const cost = () => say(`Estimated cost: ${spent === null ? 'unknown for this round' : `${dollars(spent)} this round`}, ${dollars(state.cost)} for the topic`);

  const answer = readResult(result, stage);
  const failed = stopped || code !== 0 || !result || result.is_error || !answer || !recorded;
  if (failed) {
    reportChangedAnswers(dir, given);
    cost();
    const why = stopped ? 'Stopped.'
      : result && result.is_error ? String(result.result || errors.join('\n') || result.subtype)
        : !result || code !== 0 ? noise || `claude ended with exit code ${code} and no result`
          : !answer ? 'The model finished without the result this command asks for. The files are as it left them.'
            : ['The model finished without running prep.js, so nothing was recorded.', ...answer.warnings.map((w) => `It said: ${w.text}`)].join('\n');
    stop(`${why}\nRun the same command again to pick up where this stopped`, stopped ? 130 : 1);
  }

  // Drafts would end the stage without the questions the model still has.
  if (answer.more_questions && drafted(dir)) {
    const r = cp.spawnSync(process.execPath, [SCRIPT, '--drop-drafts', dir], { encoding: 'utf8', windowsHide: true });
    if (r.error || r.status !== 0) stop(`the draft facts couldn't be dropped: ${r.error ? r.error.message : r.stderr.trim()}`);
  }
  const after = status(dir, true);
  state.round = null;
  // Left unrecorded, though they were there before the run (anything newer, the
  // user wrote meanwhile). With a warning that says why, they wait for the user
  // to change them; without one the model skipped them, and the next run sends
  // them again.
  const left = after.record.filter((l) => before.record.includes(l));
  state.sent = answer.warnings.length ? left : [];
  saveState(dir, state);

  say('');
  for (const w of answer.warnings) say(`Warning (${WARNINGS[w.kind]}): ${w.text}`);
  report(after);
  reportChangedAnswers(dir, given);
  if (left.length && !answer.warnings.length) {
    say('Not recorded, and the model didn\'t say why; it goes out again with the next round:');
    for (const l of left) say(`  ${l}`);
  }
  if (stage === 'grilling') say(answer.more_questions
    ? 'If you accept every recommendation: more questions would follow.'
    : `If you accept every recommendation: no more questions.${drafted(dir) ? ' Your answers are then recorded without another model round.'
      : /^Open: [QGV]/.test(after.line) ? ' Recording your answers still takes a model round.' : ''}`);
  cost();
}

/** Did the model draft the facts its recommendations would become? prep.js then has one for every open question. */
function drafted(dir) {
  return ['questions.md', 'grilling.md'].some((name) => {
    const file = path.join(dir, name);
    return isFile(file) && /^Draft fact: /m.test(fs.readFileSync(file, 'utf8'));
  });
}

/** The notes, status line and unclear PM replies prep.js printed. */
function report(s) {
  for (const l of [...s.notes, s.line, ...s.unclear]) if (l) say(l);
}

// ── What this run does ───────────────────────────────────────────────────────

/** Waits for Enter. False when the user stops instead. */
function waitForAnswers() {
  const rl = require('readline').createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((resolve) => {
    let entered = false;
    rl.on('close', () => { if (!entered) { say('\nStopped. The same command goes on from here.'); resolve(false); } });
    rl.question('\nAnswer in the Prep panel, then press Enter here (Ctrl+C stops). ', () => { entered = true; rl.close(); resolve(true); });
  });
}

function ask(question) {
  const rl = require('readline').createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((resolve) => {
    let answered = false;
    rl.on('close', () => { if (!answered) { say(''); resolve(false); } });
    rl.question(question, (a) => { answered = true; rl.close(); resolve(/^y(es)?$/i.test(a.trim())); });
  });
}

const HOW_TO_START = (dir) => `Nothing to prepare in ${dir}: it has no context.md and no facts.
To start a topic, write what it is about in <folder>/context.md, with paths to anything worth reading, and run: claude-fact-prep <folder>
Or pipe the text in: echo "..." | claude-fact-prep <folder>`;

async function main() {
  const o = parseArgs(process.argv.slice(2));
  const dir = path.resolve(o.folder || '.');
  if (fs.existsSync(dir) && !isDir(dir)) stop(`${dir} is a file; give the topic folder. What the topic is about goes in its context.md`);
  const text = pipedText();
  const has = (name) => isFile(path.join(dir, name));
  const started = () => ['facts.md', 'questions.md', 'grilling.md'].some(has);
  const verifying = () => has('verify.md');
  if (!text.trim() && !has('context.md') && !started() && !verifying()) stop(HOW_TO_START(dir));

  const created = !fs.existsSync(dir);
  if (created) fs.mkdirSync(dir, { recursive: true });
  const run = lockRun(dir);
  if (!run) stop(`Another run of ${path.basename(dir)} is still going. Wait for it to finish`);
  process.on('exit', run.release);

  // Verify has started: its own session handles the rest.
  if (verifying()) {
    report(status(dir, true));
    say('Verify has started (verify.md exists). Its session handles the rest; this command does nothing more here.');
    if (text.trim()) stop('The text you piped in was not saved');
    return;
  }

  if (text.trim()) {
    if (has('context.md')) stop(`${path.join(dir, 'context.md')} already exists, so the piped text was not saved. Edit that file instead`);
    fs.writeFileSync(path.join(dir, 'context.md'), text.endsWith('\n') ? text : `${text}\n`);
    say('Saved the piped text as context.md.');
  }

  /** @type {any} */
  const state = loadState(dir) || {
    stage: has('grilling.md') ? 'grilling' : 'fact-prep',
    models: {}, efforts: {}, sessions: {}, round: null, sent: [], cwd: process.cwd(), cost: 0,
  };
  if (!hasSession(state)) state.cwd = process.cwd(); // --model or --effort may have saved an earlier one
  const ctx = { dir, state, run };
  const now = status(dir, true);
  const startGrilling = o.grill && state.stage === 'fact-prep' && !state.round;
  const target = startGrilling ? 'grilling' : state.stage;
  if (o.model) state.models[target] = o.model;
  if (o.effort) state.efforts[target] = o.effort;
  if (o.model || o.effort) saveState(dir, state);
  const canResume = (stage) => state.sessions[stage]
    || stop(`There is no earlier ${stage} session to resume. Run the same command without --resume`);
  const docsFor = (stage) => {
    if (o.docs && stage !== 'grilling') say('--docs only applies to grilling; ignored for this run.');
    return o.docs && stage === 'grilling';
  };

  /** Says what comes after a stage with nothing open, unconfirmed or unrecorded. */
  const sayNext = () => say(state.stage === 'fact-prep'
    ? 'Fact-prep has nothing left to ask. Next: claude-fact-prep --grill'
    : 'Grilling has nothing left to ask. Next: run the verify skill in a new Opus session.');

  /** One round if there is something for the model, else a report. False when there is nothing left to wait for. */
  const step = async (seen) => {
    const { stage } = state;
    const answered = seen.record.some((l) => !state.sent.includes(l));
    if (answered || !started()) {
      if (o.resume) canResume(stage);
      const resume = !o.fresh && !!state.sessions[stage];
      if (answered && !resume && !o.fresh) say(`This command has no ${stage} session for this topic yet; starting one.`);
      await round(ctx, { stage, resume, kind: answered ? 'answers' : 'new', docs: docsFor(stage), before: seen });
      return settled();
    }
    // Nothing for a model. Answers of "pm" and "oos", PM replies, and drafts the
    // user accepted, prep.js handles by itself; a real call writes them down.
    report(seen.notes.length || seen.unclear.length ? status(dir, false) : seen);
    if (seen.record.length) {
      say('Already sent, but the model couldn\'t record it; change it to send it again:');
      for (const l of seen.record) say(`  ${l}`);
    }
    if (!seen.unfinished && !seen.record.length) { sayNext(); return false; }
    say('Nothing new to send.');
    return true;
  };
  /** After a round: false, saying what comes next, when it left nothing to answer or tick. */
  const settled = () => {
    const s = status(dir, true);
    if (s.unfinished || s.record.length) return true;
    if (started()) sayNext();
    return false;
  };

  let going;
  if (state.round) {
    const { stage } = state.round;
    const docs = docsFor(stage) || !!state.round.docs;
    if (o.fresh) {
      say(`The last ${stage} round was interrupted; starting it over in a new session.`);
      say('prep.js shows each comment once, so any the lost session had read won\'t be sent again. Repeat those that still matter.');
    } else {
      canResume(stage);
      say(`The last ${stage} round was interrupted; picking it up.`);
    }
    await round(ctx, { stage, resume: !o.fresh, kind: 'interrupted', docs, before: now });
    if (o.grill && stage === 'fact-prep') { say('This finished the interrupted fact-prep round. Run --grill again to start grilling.'); return; }
    going = settled();
  } else if (startGrilling) {
    if (o.resume) stop('Grilling hasn\'t started, so it has no session to resume. Run the same command without --resume');
    checkWorkingFolder(dir, state); // before asking anything
    if (now.unfinished || now.record.length || now.unclear.length) {
      say('Not everything is settled yet:');
      report(now);
      if (now.record.length) {
        say('To record:');
        for (const l of now.record) say(`  ${l}`);
      }
      if (!process.stdin.isTTY) stop('Starting grilling now needs a yes from you. Run it again without the pipe');
      if (!await ask('Start grilling anyway? [y/n] ')) { say('Grilling not started.'); return; }
      if (!now.unfinished && now.notes.length && !now.record.length) status(dir, false);
    }
    // Write down what prep.js handles by itself, so grilling reads it in facts.md.
    else if (now.notes.length) report(status(dir, false));
    await round(ctx, { stage: 'grilling', resume: false, kind: 'new', docs: o.docs, before: now });
    going = settled();
  } else going = await step(now);

  // These chose the first round's session; the rest stay in it.
  o.fresh = o.resume = false;
  while (going && process.stdin.isTTY && await waitForAnswers()) {
    if (verifying()) { say('Verify has started meanwhile. Its session handles the rest.'); return; }
    going = await step(status(dir, true));
  }
}

if (require.main === module) {
  main().catch((e) => {
    process.stderr.write(`${e instanceof Stop ? e.message : `prep: ${e.stack || e}`}\n`);
    process.exitCode = e instanceof Stop ? e.code : 1;
  });
}

module.exports = { findClaude };
