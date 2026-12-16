# fact-prep-grill

A cheap model lays out the facts and open questions for a ticket; you read every line; an
expensive model grills you on the gaps in a fresh session.

- `skills/fact-prep/` — the fact-prep skill (run it on Haiku) and `prep.js`, the only write path
  for both skills
- `skills/grilling/` — grilling (run it on Opus). Starts from `facts.md` when fact-prep built one
- `skills/to-spec/` — a fork of Matt Pocock's `to-spec`, run at the end of the grill session. It
  writes the spec from the facts and `grilling.md` instead of exploring the repo, and keeps only
  user stories that encode a decision, constraint or edge case
- `test/smoke.sh` — runs `prep.js` through one ticket and checks every line it prints
- `extension/` — VS Code editor for the files: one fact or question on screen at a time
- `deploy.sh` — packages and installs the extension, then checks the installed skills match
  this repo (it doesn't copy them)

All files for a ticket live in `<task folder>/.prep/<ticket>/`: `facts.md`, `questions.md`,
`grilling.md`. `.prep/pm-questions.md` and `.prep/out-of-scope.md` are shared by the tickets
beside them.

## PM questions

`pm-questions.md` lists every question sent to the PM, across tickets. `prep.js` adds
` (answered)` to a line once its question closes, so the lines without it are still waiting.

A PM's answers can come back through `.prep/pm-inbox.md`. Another session, or you, appends lines
to it, and `prep.js` picks them up on its next call for that ticket:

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

## Git commits

`prep.js` leaves git alone unless you turn commits on. To do that everywhere, set `PREP_COMMIT` in
`~/.claude/settings.json`:

```json
{ "env": { "PREP_COMMIT": "1" } }
```

Then, if the task folder is inside a git repo, it commits after every call that changes a file. It
commits only the `.prep/` files that call wrote, never anything else you have changed or staged.
Every message starts `prep: `, for example `prep: #T1 Batch 2: F3–F4, G1 appended.`, so the
commits are easy to find, squash or drop.

Those commits are the history of a ticket: `git log -p .prep/` shows what changed in each round,
and `git checkout` undoes a bad one.

To leave one task folder out, create an empty file `.prep/no-commit` in it.

## Installing the skills

This repo doesn't place the skills. Copy `skills/fact-prep/`, `skills/grilling/` and
`skills/to-spec/` into your skills folder however you manage skills. Two things the skills assume:

- **`prep.js` sits at `~/.claude/skills/fact-prep/prep.js`.** Both skills call it at that path.
  If you put it elsewhere, change the path in both `SKILL.md` files.
- **`grilling` replaces Matt Pocock's `grilling`.** Same name on purpose, so `grill-with-docs`
  and `wayfinder` reach it. Without a `facts.md` it grills from the conversation, as his does.

`prep.js` needs Node 18+ and nothing else.

To let the skills call the script without a prompt, add to `permissions.allow` in
`~/.claude/settings.json`:

```
"Bash(node ~/.claude/skills/fact-prep/prep.js:*)"
```

`prep.js` reads files with either line ending and always writes LF.

## Smoke test

From the repo root, in bash (macOS's own and Git Bash work; the test needs it, `prep.js` doesn't):

```bash
bash test/smoke.sh
```

To test another build of the script, pass the command: `bash test/smoke.sh node path/to/prep.js`.

It prints `ok` or `FAIL` per check, then `all passed`.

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

G questions work like Q. Lines that don't start with a number go to the model as they are.

**In the files:**

- `ANSWER Q6: <text>` under the question, in `questions.md` (`ANSWER G6:` in `grilling.md`)
- tick a fact you agree with: `- [x] **F5** ...`
- `CORRECTION F5: <text>` in `facts.md`, for a fact that's wrong
- `COMMENT F5: <text>` in `facts.md`, on a ticked fact

Then tell the model you answered in the files. `prep.js` lists what isn't recorded yet under
`To record:`.

A question can come with no recommendation (`➡️ No recommendation`) when the model has too
little to go on, the options are equally good, or the answer is your preference. "yes" means
nothing there; give the answer itself.

## Prompt cache and grill sessions

Every turn re-sends the whole conversation. Claude Code caches that prefix, and a cached read
costs a small fraction of base input. The cache lives for one TTL after the last request.

**Which TTL you get.** On a Claude subscription within plan usage, the main conversation gets 1
hour. On an API key, usage credits past your plan's limit, or a cloud provider, it gets 5
minutes. Plans billed at API rates are probably on 5 minutes; check yours:

    claude -p "hello" --output-format json

Under `usage.cache_creation`, non-zero `ephemeral_5m_input_tokens` means 5-minute writes and
`ephemeral_1h_input_tokens` means 1-hour. `/usage` shows the session's hit ratio, and the clock
icon in the VS Code chat's prompt box counts down the time the cache has left.

**Why it matters here.** A grill pause while you read code often outlasts 5 minutes. The first
reply after it re-writes the whole prefix at write price.

- **Batch your answers.** Send one reply after a pause, not several: one miss instead of
  several. (`prep.js --reply` records the batch; it doesn't change the cache cost.)
- **Consider `promptCacheTtl: "1h"`** in settings (Claude Code v2.1.242+) if pauses of 5–60
  minutes are common. 1-hour writes cost 2x base input against 1.25x for 5-minute ones, so it
  loses money on sessions that never go idle. Compare the hit ratio before and after.
- **Restart after a long gap.** If the pause outlasted the TTL and the context is large, a fresh
  Opus session from `grilling.md` plus the fact files can cost less than continuing.
- **Switch models only between stages.** A mid-session switch, including a skill whose
  frontmatter sets `model:`, re-reads the whole history uncached. Sub-agents are fine: they
  get their own small context.
