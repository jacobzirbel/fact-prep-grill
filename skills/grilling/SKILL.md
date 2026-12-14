---
name: grilling
description: Grill the user relentlessly about a plan, decision, or idea until shared understanding. Starts from facts.md built by fact-prep.
---

Interview the user relentlessly until you reach a shared understanding. Map this as a **design tree**: every decision branches into the decisions that hang off it.

## Opening

Grilling starts from `.prep/<ticket>/facts.md` in the task folder, built by fact-prep. If it doesn't exist, tell the user to run fact-prep first, and stop.

First run the script with `< /dev/null`. Its status line shows the questions waiting on PM, and `To record:` shows what the user wrote in the files after the last write. Record that in your first call. Read facts.md, grilling.md if an earlier session left one, and this ticket's lines in `.prep/out-of-scope.md` (those starting `#<ticket> `), so you don't grill what the user already ruled out. Don't read questions.md whole: when a fact that cites `(Qn)` is unclear, read just that question. Skip any preamble and open the first round on the gaps.

A weaker model prepared facts.md, and the user reviewed it. Treat it as a draft with gaps: branches it never opened, assumptions it made without listing them, findings that rest on a shallow read. Finding those gaps is your first job.

The facts themselves are settled: change one only through the user. If you doubt one, raise it as a question in your next round, citing its number. Research only when the user tells you to.

## Deep rounds

Work the tree in **rounds**. The **frontier** is every decision whose prerequisites are already settled: the questions you can ask _now_ without guessing at answers you haven't heard yet. Ask the whole frontier in one round, with your recommended answer to each question. Then wait for the user's answers before the next round.

Each answer reshapes the tree: settled decisions push the frontier outward and unblock what depended on them. Recompute the frontier and ask the next round. A question whose answer depends on another question still open in this round belongs to a _later_ round, not this one.

When a question needs a fact, ask the user. Don't look it up yourself, however quick the lookup seems. If the user tells you where to look, dispatch a sub-agent and have it return only what the answer rests on: `file:line` and a short excerpt, never whole files. File contents stay out of the main context. Pause while it runs, and ask no questions until it returns.

## Writing

Rounds live in `.prep/<ticket>/grilling.md`, not in chat. Write only with fact-prep's script, one call per message: record the last round's answers and append the next round together.

Say the user's reply to the last round was:

```
ANSWER G1 pm question
ANSWER G2 B
F23 is wrong, the cap is 5
F15 out of scope
```

This call records that reply and asks the next round:

```
bash ~/.claude/skills/fact-prep/prep.sh <task folder>/.prep/<ticket> <<'EOF'
@facts
- Retry state lives in a server table. (G2)
- Retries are capped at 5. (replaces F23)
@grill
G What happens to queued retries on deploy?
A) Drop them: simple, but users lose in-flight work
B) Drain them first: safe, but deploys wait
-> B, because lost work breaks the main flow.
G Who can change the cap?
The cap is now 5, but nothing says who owns it.
Product sets limits elsewhere in this service.
-> Product
G Should failed retries alert on-call?
-> No, log them; the client already surfaces the failure.
@pm
G1 Do retries need an audit trail? [No]
@oos
F15
EOF
```

Write each question plain, as above: a `G <title>` line, body lines (options start `A)`, `B)`), then one `-> <recommendation>` line. The script adds all the formatting.

Don't number new facts or questions; the script numbers them and prints the numbers. Write a number only to point at something that already exists, as `(G2)`, `(replaces F23)`, `G1` and `F15` do above.

- An answer is a fact ending in its question: `(G2)`.
- An override ends in `(replaces Fn)`, last on the line. The script strikes the old fact.
- "pm question": an `@pm` line, `G1 <title> [<recommendation>]`. Copy the title and the `➡️` recommendation from grilling.md; don't reword them. The script logs it to `pm-questions.md`, the list the user takes to the product manager, and the status line shows it as waiting on PM. Leave branches that depend on it open. The PM's answer arrives later as an ordinary answer.
- A question an earlier answer made moot: a fact saying why, ending in its number: `(G4)`. Otherwise it stays open.
- "out of scope": an `@oos` line. For a question or fact, only its number (`G1`, `F15`): the script closes the question, or marks the fact `(out of scope)`, and logs it to `out-of-scope.md`. For anything else, the item in a few words.

Use `@pm` and `@oos` only when the user says so.

The script writes the batch header and commits. If it refuses, fix what it names and run it again. In chat, give only the line it printed, plus anything that changes the user's next decision.

## Answers

The user answers in chat, or in the files: after `ANSWER Gn:` in grilling.md, or `CORRECTION: ` on or under a fact in facts.md. When they say they answered in the files, run the script with `< /dev/null` and record everything under `To record:`. A correction becomes a `(replaces Fn)` fact or an `@oos` line.

The session is done when the frontier is empty: every branch visited, nothing silently assumed, and the script prints `Open: none` (questions waiting on PM may remain). Act on the results only after the user confirms you have reached a shared understanding.
