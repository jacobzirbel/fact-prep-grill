---
name: grilling
description: Grill the user relentlessly about a plan, decision, or idea until shared understanding. Use when the user wants to stress-test their thinking, or uses any 'grill' trigger phrases. Starts from facts.md if fact-prep built one.
---

Interview the user relentlessly until you reach a shared understanding. Map this as a **design tree**: every decision branches into the decisions that hang off it.

## Opening

Grilling works in `.prep/<ticket>/` in the task folder. For a wayfinder ticket at `issues/NN-<slug>.md`, `<ticket>` is `NN-<slug>`. Otherwise use the ticket the user names; if they named none, pick a short slug for the task and give it in your first message.

If `.prep/<ticket>/facts.md` doesn't exist, start from the conversation and the files the user gave you; the answers you record start facts.md. Skip the rest of this section.

First run the script with `< /dev/null`. Its status line shows the questions waiting on PM, and `To record:` shows what the user wrote in the files that isn't recorded yet. Record that in your first call. Read facts.md, grilling.md if an earlier session left one, and this ticket's lines in `.prep/out-of-scope.md` (those starting `#<ticket> `), so you don't grill what the user already ruled out. Don't read questions.md whole: when a fact that cites `(Qn)` is unclear, read just that question. Skip any preamble and open the first round on the gaps.

A weaker model prepared facts.md, and the user reviewed it. Treat it as a draft with gaps: branches it never opened, assumptions it made without listing them, findings that rest on a shallow read. Finding those gaps is your first job.

The facts themselves are settled: change one only through the user. If you doubt one, raise it as a question in your next round, citing its number. Research only when the user tells you to.

## Deep rounds

Work the tree in **rounds**. The **frontier** is every decision whose prerequisites are already settled: the questions you can ask _now_ without guessing at answers you haven't heard yet. Ask the whole frontier in one round, with your recommended answer to each question. Then wait for the user's answers before the next round.

Each answer reshapes the tree: settled decisions push the frontier outward and unblock what depended on them. Recompute the frontier and ask the next round. A question whose answer depends on another question still open in this round belongs to a _later_ round, not this one.

When a question needs a fact, ask the user. Don't look it up yourself, however quick the lookup seems. If a lookup would clearly beat asking, say what you'd look for and why, and let the user decide. If the user tells you where to look, dispatch a Sonnet sub-agent and have it return only what the answer rests on: `file:line` and a short excerpt, never whole files. File contents stay out of the main context. Pause while it runs, and ask no questions until it returns.

## Writing

Rounds live in `.prep/<ticket>/grilling.md`, not in chat. Write `.prep/` files only with fact-prep's script, one call per message: record the last round's answers and append the next round together. Docs other skills keep, like domain-modeling's `CONTEXT.md` and ADRs, are written as those skills say.

Say the script's last output was:

```
Open: G1–G2. Next: F30, Q9, G3.
To record:
F23 CORRECTION: the cap is 5
F15 CORRECTION: out of scope
G1 ANSWER: pm
G2 ANSWER: B
```

This call records all of it and asks the next round:

```
node ~/.claude/skills/fact-prep/prep.js <task folder>/.prep/<ticket> <<'EOF'
@facts
- F30 Retry state lives in a server table. (G2)
- F31 Retries are capped at 5. (replaces F23)
@grill
G3 What happens to queued retries on deploy?
A) Drop them: simple, but users lose in-flight work
B) Drain them first: safe, but deploys wait
-> B, because lost work breaks the main flow.
G4 Who can change the cap?
The cap is now 5, but nothing says who owns it.
Product sets limits elsewhere in this service.
-> Product
G5 Should failed retries alert on-call?
-> No, log them; the client already surfaces the failure.
G6 Which dashboard shows the retry rate?
-> none
@pm
G1
@oos
F15
EOF
```

Write each question plain, as above: a `G<n> <title>` line, body lines (options start `A)`, `B)`), then one `-> <recommendation>` line. Recommend when you can. Write `-> none` when you can't honestly: too little to go on, options equally good, or it's the user's preference; a recommendation there anchors the user for no reason. The script adds all the formatting.

Number new facts (`- F30 ...`) and questions (`G3 ...`) yourself, going on from the `Next:` numbers in the last status line the script printed. Grilling questions start at G1. The script refuses a batch that skips or repeats a number, and gives each fact a `[ ]` box; don't write one. Only the user ticks a box. To point at something that already exists, use its number, as `(G2)`, `(replaces F23)`, `G1` and `F15` do above.

- An answer is a fact ending in its question: `(G2)`. Every answer cites its question, even when it also replaces a fact.
- An override ends in `(replaces Fn)`, last on the line. The script strikes the old fact.
- An answer that also overrides a fact carries both, the question first: `(G2) (replaces F23)`.
- `pm` or "pm question": an `@pm` line with the number alone (`G1`). The script copies the title and recommendation, logs it to `pm-questions.md`, the list the user takes to the product manager, and the status line shows it as waiting on PM. Leave branches that depend on it open. The PM's answer arrives later as an ordinary answer.
- A question an earlier answer made moot: a fact saying why, ending in its number: `(G4)`. Otherwise it stays open.
- `oos` or "out of scope", on a question or as a correction: an `@oos` line. For a question or fact, only its number (`G1`, `F15`): the script closes the question, or marks the fact `(out of scope)`, and logs it to `out-of-scope.md`. For anything else, the item in a few words.

Use `@pm` and `@oos` only when the user says so.

The script writes the batch header and commits. If it refuses, fix what it names and run it again. In chat, give only the line it printed, plus anything that changes the user's next decision.

## Answers

The user answers in chat, or in the files: after `ANSWER Gn:` in grilling.md, or as `CORRECTION Fn: ` and `COMMENT Fn: ` lines in facts.md. Either way you read their answers from the script, never from the files:

- They answered in the files, or just say "done": run the script with `< /dev/null`.
- They answered in chat: pass their message to the script as is, with `--reply`, the same call as above with `--reply` before the ticket path and their message in the heredoc. It writes their answers into the files and prints the same output as `< /dev/null`. Don't reword their message or fix it first. If it refuses, show the user its message, which ends with the format, and wait. If they ask how to answer, run the script with `--format` alone and show its output.

Its `To record:` lists what isn't recorded yet, by number. A number you don't remember is in facts.md or grilling.md. Lines under `Not items, for you to handle:` are the rest of a chat reply: act on them if their meaning is plain, otherwise ask. An answer marked `(there was no recommendation to accept)` means nothing yet: ask what they meant.

Record everything under `To record:` in your next call, whether it came from `< /dev/null`, `--reply`, or followed a write. A comment is printed only once. A line marked `(not in facts.md)` or `? unparsed:` is the user's, in a shape the script can't place: record it if its meaning is plain, otherwise ask. It keeps printing until the user fixes it in the file.

- A correction is acted on as written: the content it gives becomes a `(replaces Fn)` fact, a "look again" goes to a sub-agent as above, and a ruling-out becomes an `@oos` line.
- A comment is a note on a fact the user confirmed. If it adds something, write that as a new fact; otherwise there is nothing to record.

The status line lists `Unconfirmed:` facts, the ones the user hasn't ticked or corrected yet, including the ones you record.

The session is done when the frontier is empty: every branch visited, nothing silently assumed, and the script prints `Open: none` with no `Unconfirmed:` (questions waiting on PM may remain). Act on the results only after the user confirms you have reached a shared understanding.

When wayfinder resolves a ticket, its `## Answer` is the decision in a line or two plus a link to `.prep/NN-<slug>/facts.md`. facts.md stays the detailed record; don't copy it into the ticket.
