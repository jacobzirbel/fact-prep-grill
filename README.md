# fact-prep-grill

Prepares a topic for building, from the VS Code terminal. Fact-prep lays out the facts and
open questions; you read every line; grilling questions you on the gaps; verify checks the facts
against the code. The result is `facts.md`, to use for whatever you like: a spec, tickets, the work
itself. Which model runs each stage is [in flux](#models).

- `skills/fact-prep/` — the fact-prep skill, `prep.js`, the only write path for the topic files,
  and `prep-run.js`, the `claude-fact-prep` command
- `skills/grilling/` — grilling. Starts from `facts.md` when fact-prep built one
- `skills/verify/` — verify, which you run by hand
- `test/` — tests for `prep.js` and the command (see [Tests](#tests))
- `extension/` — VS Code editor for the files: one fact or question on screen at a time
- `deploy.sh` — packages and installs the extension, then checks the installed skills match
  this repo (it doesn't copy them)

## The command

Write what the topic is about in `context.md`, with paths to anything worth reading, and run
`claude-fact-prep` on its folder. Or pipe the text in, which saves it as `context.md`:

```bash
echo "Raise the upload retry limit. See docs/uploads.md" | claude-fact-prep topics/retry-limit
```

The model writes facts and questions, and the command waits. A fact it looked up cites its source;
one without a source is for you to check. Nothing counts as settled until you tick it. The questions
include how the new thing should behave, such as "How does the modal close?", with what the model would
assume as the recommendation, so you can correct it before a bigger model builds on it. Fact-prep
doesn't ask how to build anything; design choices come up in grilling. Read and answer in the Prep
panel, then press Enter in the terminal: your answers go to the same session, which still has its
context and its cache. When there is nothing new to send, it says what is open and costs nothing.

In grilling, when the model would have no more questions if you accepted every recommendation, it also drafts the
fact each one would become, shown under its question. Accept them all and press Enter: the drafts
become ticked facts without calling the model. Any other answer, a correction or a comment drops the
drafts, and your answers go to the model as usual.

If you stop it, a run fails or the terminal closes, run the same command again. It goes on in the
same session.

| Argument | Meaning |
| --- | --- |
| `[folder]` | The topic folder. Defaults to the current folder. |
| `--grill` | Start grilling. Asks y/n first if anything is open, unconfirmed or not recorded yet, or a PM reply is unclear. |
| `--fresh` | Start a new session for this run. |
| `--resume` | Resume the stage's last session. This is the default; with the flag, it stops if there is none. |
| `--model <name>` | Use this model for the stage, now and in later runs. |
| `--effort <level>` | `low`, `medium`, `high`, `xhigh` or `max` for the stage, now and in later runs. |
| `--docs` | Let grilling also update `CONTEXT.md` and `docs/adr/`, through `grill-with-docs`. |

Fact-prep and grilling each run in one session of their own.

**Working folder:** the folder you are in when a topic's first session starts, usually the project's
root. The command prints it then and uses it on every later run, wherever you run it from. Paths in
`context.md` are relative to it. It can't be the topic folder or one below it: the command stops
before calling the model and says so. Checking a topic's status from inside its folder works.

**Shared context:** your `CLAUDE.md` files are kept out of these runs. For what every topic needs,
write `prep-context.md` in the folder above the topics, beside `pm-questions.md`: a few lines
pointing at files such as `GLOSSARY.md`, with paths relative to the working folder. Each new
fact-prep and grilling session is told to read it first.

The cost shown is Claude Code's own estimate. A run that is killed reports none; if its session is
resumed, its cost is counted then.

**What the model may do:** read and search files, run `prep.js`, and in grilling start a
lookup. Anything else is refused, with one line saying what. So is `prep.js --reply`, which is only
for what you say in chat. Settings files are left out of these runs, so your `allow` rules and hooks
don't apply. The `deny` rules, `env` and sign-in settings in your user `settings.json`
(`~/.claude/settings.json`) are carried over; a project's settings, its `deny` rules included, are not.

### Models

The model for each stage is in flux. The current defaults:

| Stage | Model | Effort |
| --- | --- | --- |
| Fact-prep | Haiku | High |
| Grilling | Sonnet, also for lookups | Claude Code's default |
| Verify | Opus, which you pick yourself when you open the session | Yours |

`--model` and `--effort` change it for one topic's fact-prep or grilling. Haiku costs five times as
much per token once a prompt passes 100,000 tokens; `--fresh` starts a long topic over in a new session.

### Calling it `claude-fact-prep`

In zsh, add to `~/.zshrc`:

```bash
claude-fact-prep() { node ~/.claude/skills/fact-prep/prep-run.js "$@"; }
```

In PowerShell, add to the file `$PROFILE` names:

```powershell
function claude-fact-prep {
  $script = "$HOME/.claude/skills/fact-prep/prep-run.js"
  if ($MyInvocation.ExpectingInput) { $input | node $script @args } else { node $script @args }
}
```

## Verify

When grilling has nothing left to ask, open a new session and run the `verify` skill on the
topic folder. It checks every fact against the code and asks about the problems as V questions in
the panel. Answer, then tell the same session: it records the answers as facts. If it finds nothing
to ask, `verify.md` says `No problems found.`

Verify writes nothing beyond that unless you ask. Say "verify this, then write a spec" and it asks its
questions, then records your answers and writes the spec in one turn. With nothing to ask, it writes
the spec right away.

Once `verify.md` exists, `claude-fact-prep` only shows the status.

## Folders

A topic is any folder, and its name is the folder's name:

```
<any folder>/
  pm-questions.md     shared by the topics in this folder
  pm-inbox.md
  prep-context.md     optional, read first by every new session
  my-topic/
    context.md        what you want, and paths to anything to read
    facts.md
    questions.md      Q, from fact-prep
    grilling.md       G, from grilling
    verify.md         V, from verify, or a note that it found no problems
    out-of-scope.md
    replies.md        the model's answers to what you asked; no model reads it
    .prep-state.json  written only by the command
```

Existing `.prep/<ticket>` folders keep working as they are, with one change: `out-of-scope.md` used
to be shared in `.prep/` and now lives in each topic. Copy the lines starting `#<ticket> ` from
`.prep/out-of-scope.md` into `.prep/<ticket>/out-of-scope.md`, unchanged. Until you do, questions
ruled out there show as open again.

## PM questions

`pm-questions.md` lists every question sent to the PM, across topics. `prep.js` adds
` (answered)` to a line once its question closes, so the lines without it are still waiting.

A PM's answers can come back through `pm-inbox.md`, beside it. Another session, or you, appends lines
to it, and `prep.js` picks them up on its next call for that topic:

```
PM-ANSWER T4/Q1 (Dana, teams, 2026-12-16): "Product, via the admin page"
PM-UNCLEAR T4/Q2 (Dana, teams, 2026-12-16): "Which limit?"
```

- **`PM-ANSWER`** goes into the question's `ANSWER` line, with `(PM: Dana, teams, 2026-12-16)`
  after it, and the inbox line gets ` (used)`. The question must be waiting on PM, with its
  answer still empty or `pm`. A line that can't be filed is named on every call until you fix it.
- **`PM-UNCLEAR`** is a reply that doesn't settle the question. It prints once, under
  `PM reply unclear`, and gets ` (seen)`. You decide whether to ask the PM again or answer it
  yourself.

Any other line is left alone.

## What it does to your git repo

**With `PREP_COMMIT=1` set, `prep.js` commits after every call that changes a file, if the topic
folder is inside a git repo.** It is off by default. It commits only the files that call wrote,
never anything else you have changed or staged. Every message starts `prep: `, for example
`prep: #T1 Batch 2: F3–F4, G1 appended.`, so the commits are easy to find, squash or drop.

Those commits are the history of a topic: `git log -p <topic folder>` shows what changed in each round,
and `git checkout` undoes a bad one.

To turn them off for some topics, create an empty file `no-commit` in the folder above them.
`prep.js` then writes the files and leaves git alone.

## Installing the skills

This repo doesn't place the skills. Copy `skills/fact-prep/`, `skills/grilling/` and
`skills/verify/` into your skills folder however you manage skills. Two things the skills assume:

- **`prep.js` sits at `~/.claude/skills/fact-prep/prep.js`.** The skills call it at that path.
  If you put it elsewhere, change the path in the `SKILL.md` files.
- **`grilling` replaces Matt Pocock's `grilling`.** Same name on purpose, so `grill-with-docs`
  and `wayfinder` reach it. Without a `facts.md` it grills from the conversation, as his does.

`prep.js` refuses a fact that cites a file or line that doesn't exist, as in `(src: upload.ts:40-62)`.
It looks for the path from the folder it runs in, so start your own sessions in the project's root.

`prep.js` needs Node 18+ and nothing else. The command also needs `claude` on the PATH, logged in.

To let the skills call the script without a prompt in your own sessions, add to `permissions.allow` in
`~/.claude/settings.json`:

```
"Bash(node ~/.claude/skills/fact-prep/prep.js:*)"
```

`prep.js` reads files with either line ending and always writes LF.

## Tests

From the repo root, in bash (macOS's own and Git Bash work; the tests need it, the scripts don't):

```bash
bash test/smoke.sh
```

```bash
bash test/run.sh
```

`smoke.sh` tests `prep.js`, and `run.sh` the command, without calling a model. To test another
build of `prep.js`, pass the command: `bash test/smoke.sh node path/to/prep.js`.

`test/run-real.sh` tests the command with the real `claude`. It costs a few cents and takes about a
minute; nothing runs it for you.

Each prints `ok` or `FAIL` per check, then `all passed`.

## Answering

Answer in the editor extension, in the files, or in chat. All three end up in the files.

**In chat**, one item per line. The model passes your message to `prep.js --reply`, which
writes it into the files; it refuses the whole message if one item line is wrong, and says
which. `node ~/.claude/skills/fact-prep/prep.js --format` prints this list:

```
F5 ok               tick F5; also F1-F9 ok, or F1, F4 ok
F5 ok, <note>       tick F5 and comment on it
F5 wrong: <text>    correct F5; F5 wrong alone asks for another look
F5 note: <text>     comment on F5
F5 oos              F5 is out of scope
Q3 <answer>         answer Q3; Q3 yes takes the recommendation
Q3 pm               Q3 goes to the PM
Q3 oos              Q3 is out of scope
```

G and V questions work like Q. Lines that don't start with a number go to the model as they are.

**In the files:**

- `ANSWER Q6: <text>` under the question, in `questions.md` (`ANSWER G6:` in `grilling.md`,
  `ANSWER V6:` in `verify.md`)
- tick a fact you agree with: `- [x] **F5** ...`
- `CORRECTION F5: <text>` in `facts.md`, for a fact that's wrong
- `COMMENT F5: <text>` in `facts.md`, on a ticked fact

If a comment, a correction or an answer asks something, the model answers in `replies.md`, not in
`facts.md`, which later sessions read:

```
ASKED Q6: what is a cap?
REPLY Q6: The most retries one upload gets. Asked again as Q9.
```

The panel shows new replies in its Replies tab, before Facts, until you click `Got it`. If your answer
decided something too, that part becomes a fact. If it only asked, or you didn't understand the
question, the model asks it again as a new question, `Q9 ... (replaces Q6)`; Q6 is closed and keeps what
you wrote. If a correction only asked, the fact is yours to confirm again: it is unticked, and the
correction becomes a comment.

To put a question off, answer `defer`. It becomes a fact saying that it is not decided yet, and
grilling asks about it and replaces that fact.

Then press Enter where `claude-fact-prep` waits, or in a session of your own tell the model you answered. `prep.js` lists what isn't recorded yet under
`To record:`.

A question can come with no recommendation (`➡️ No recommendation`) when the model has too
little to go on, the options are equally good, or the answer is your preference. "yes" means
nothing there; give the answer itself.
