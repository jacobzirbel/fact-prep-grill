# fact-prep-grill

A cheap model lays out the facts and open questions for a ticket; you read every line; an
expensive model grills you on the gaps in a fresh session.

- `skills/fact-prep/` — the fact-prep skill (run it on Haiku) and `prep.js`, the only write path
  for both skills
- `skills/grilling/` — grilling (run it on Opus). Starts from `facts.md` when fact-prep built one
- `test/smoke.sh` — runs `prep.js` through one ticket and checks every line it prints
- `extension/` — VS Code editor for the files: one fact or question on screen at a time
- `deploy.sh` — packages and installs the extension, then checks the installed skills match
  this repo (it doesn't copy them)

All files for a ticket live in `<task folder>/.prep/<ticket>/`: `facts.md`, `questions.md`,
`grilling.md`. `.prep/pm-questions.md` and `.prep/out-of-scope.md` are shared by the tickets
beside them.

## Installing the skills

This repo doesn't place the skills. Copy `skills/fact-prep/` and `skills/grilling/` into your
skills folder however you manage skills. Two things the skills assume:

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

`prep.js` commits with `core.autocrlf=false`, so the files stay LF in the repo. If the task repo
has `core.autocrlf=true`, fresh checkouts get CRLF; set it to `false` for that repo.

## Smoke test

From the repo root, in a bash shell with GNU sed (Git Bash works; the test uses them, `prep.js`
doesn't):

```bash
bash test/smoke.sh
```

To test another build of the script, pass the command: `bash test/smoke.sh node path/to/prep.js`.

It prints `ok` or `FAIL` per check, then `all passed`.

## Answering in the files

You can answer in chat, or in the files:

- `ANSWER Q6: <text>` under the question, in `questions.md` (`ANSWER G6:` in `grilling.md`)
- tick a fact you agree with: `- [x] **F5** ...`
- `CORRECTION F5: <text>` in `facts.md`, for a fact that's wrong
- `COMMENT F5: <text>` in `facts.md`, on a ticked fact

Then tell the model you answered in the files. `prep.js` lists what isn't recorded yet under
`To record:`.
