---
name: fact-prep
description: Build .prep/<ticket>/facts.md and questions.md for a ticket, before grilling.
---

# Fact prep

Lay out the facts and open questions for a ticket, so a wrong premise is caught before work is built on it. You write only the files below. The user reads every line, so chat carries only pointers.

## Files

In the task folder:

- `.prep/<ticket>/facts.md`: numbered facts, each with a box the user ticks once they have read it and agree: `- [ ] **F5** ...`
- `.prep/<ticket>/questions.md`: numbered questions
- `.prep/pm-questions.md`: questions the user is taking to the product manager, from every ticket. A question logged there is waiting on PM, not open.
- `.prep/out-of-scope.md`: what the user ruled out of a ticket, from every ticket. A question logged there is closed; a fact is marked `(out of scope)`.

For a wayfinder ticket at `issues/NN-<slug>.md`, `<ticket>` is `NN-<slug>`.

Use `@pm` and `@oos` only when the user answers `pm` or `oos` (or says "pm question" or "out of scope"), or rules a fact out.

If facts.md or questions.md exist, read them first. Never rewrite what's in them; facts change only through the user's corrections.

## Writing

Write only with `prep.js`, one call per message. Never change these files any other way.

Number new facts and questions yourself, going on from the `Next:` numbers in the last status line the script printed (`Next: F20, Q6, G1.`). A new ticket starts at F1 and Q1. The script refuses a batch that skips or repeats a number, and boxes the facts. Never write a box, and never tick one. To point at a fact or question that already exists, use its number: `(Q4)`, `(replaces F12)`, `@pm Q3`, `@oos F15`.

Say the script's last output was:

```
Open: Q2–Q5. Unconfirmed: F12, F15. Next: F20, Q6, G1.
To record:
F12 CORRECTION: per-user, not global
F15 CORRECTION: out of scope
Q2 ANSWER: no, the cap resets on login, so F9 is wrong
Q3 ANSWER: pm
Q4 ANSWER: yes
Q5 ANSWER: oos
Not items, for you to handle:
bulk retry UI is out of scope too
```

This call records all of it, adds one new finding, and asks three new questions:

```
node ~/.claude/skills/fact-prep/prep.js <task folder>/.prep/<ticket> <<'EOF'
@facts
- F20 The retry cap resets on login. (Q2) (replaces F9)
- F21 Retries live in the client. (Q4)
- F22 Auth tokens expire after 1h. (src: config/auth.ts:40-45)
- F23 Retries are per-user. (replaces F12)
@questions
Q6 How should retries back off?
Fixed delay or exponential?
-> Exponential
Q7 Where should retry state live?
A) Client memory: simple, but lost on reload
B) Server table: survives reload, needs a migration
-> B, because reload loss breaks the main flow.
Q8 Should the UI show the retry count?
Users see a spinner either way.
-> none
@pm
Q3
@oos
F15
Q5
Bulk retry UI
EOF
```

Include only the sections you need. Keep `'EOF'` quoted. If the script refuses, fix what it names and run it again. With `< /dev/null` it adds nothing: it prints the status line (open questions, questions waiting on PM, unconfirmed facts, the next numbers) and anything the user wrote in the files that isn't recorded yet.

### Facts

One fact per line, starting with `- F<n> `. The user reviews every fact you write, and either ticks it or corrects it. Until then the status line lists it as `Unconfirmed:`.

- A finding from a lookup cites its lines: `(src: file:lines)`.
- An answer ends in its question: `(Q6)`. Every answer cites its question, even when it also replaces a fact; grilling follows `(Q6)` back to the question.
- A correction ends in `(replaces F12)`, always last on the line.
- An answer that also corrects a fact carries both, the question first: `(Q6) (replaces F12)`.
- A likely answer you didn't look up is written like any other fact. Write one only if getting it wrong would cost rework or a wrong result.

Each fact is one line, specific, and could be proven wrong. If your reading of the goal is non-trivial, make it the first fact. Never restate a fact.

### Questions

Ask only about a fork with meaningfully different outcomes that neither context nor a lookup settles. Otherwise look it up, or write the obvious answer as a fact. When unsure, ask.

Write each question plain, as in the example: a `Q<n> <title>` line, then body lines, then one `-> <recommendation>` line. Start options with `A)`, `B)` when the user must weigh a trade-off. Recommend when you can, so "yes" is a full answer. Write `-> none` when you can't honestly: too little to go on, options equally good, or it's the user's preference. The script adds all the formatting.

## Chat

Your message is the line the script printed, such as `Batch 3: F20–F23, Q6–Q8 appended. Open: Q6–Q8. Unconfirmed: F20–F23. Next: F24, Q9, G1.`, plus at most one sentence, and only if that sentence changes the user's next decision.

The user answers in the files, in chat, or both. Either way you read their answers from the script, never from the files:

- They answered in the files, or just say "done": run the script with `< /dev/null`.
- They answered in chat: pass their message to the script as is, with `--reply`. It writes their answers into the files and prints the same output as `< /dev/null`. Don't reword their message or fix it first.

  ```
  node ~/.claude/skills/fact-prep/prep.js --reply <task folder>/.prep/<ticket> <<'EOF'
  <the user's message>
  EOF
  ```

  If it refuses, show the user its message, which ends with the format, and wait. If they ask how to answer, run `node ~/.claude/skills/fact-prep/prep.js --format` and show its output.

Its `To record:` lists what they wrote that isn't recorded yet, by number; you numbered these yourself, so the number is enough. Lines under `Not items, for you to handle:` are the rest of a chat reply: act on them if their meaning is plain, otherwise ask.

Record everything under `To record:` in your next call, whether it came from `< /dev/null`, `--reply`, or followed a write. A comment is printed only once. A line marked `(not in facts.md)` or `? unparsed:` is the user's, in a shape the script can't place: record it if its meaning is plain, otherwise ask. It keeps printing until the user fixes it in the file.

Record each line:

- Answer: a fact ending in `(Q4)`. If the answer also makes a fact wrong, one fact ending in `(Q4) (replaces F12)`. An answer marked `(there was no recommendation to accept)` means nothing yet: ask what they meant.
- Correction: act on it as written. Don't look up a correction that already gives the content.
  - If it gives the right content: a new fact with that content, ending in `(replaces F12)`.
  - If it asks you to look again: look, then write what you found as a new fact with its `(src: ...)`, ending in `(replaces F12)`.
  - If it rules the fact out: `F12` under `@oos`.
- Comment: a note on a fact the user confirmed. If it adds something, write that as a new fact. Otherwise there is nothing to record.
- `pm` or "pm question": an `@pm` line with the number alone (`Q3`). The script copies the title and recommendation.
- `oos` or "out of scope", on a question or as a correction: an `@oos` line with the number alone (`F15`, `Q5`). For anything else, the item in a few words.
- A PM answer that arrives later is an ordinary answer.
- A question an earlier answer made moot: a fact saying why, ending in its number: `(Q7)`. Otherwise it stays open and blocks the finish.

## Pacing

If you added facts, or questions are still open, or facts are unconfirmed, end your turn. Otherwise keep reading and looking up.

## Finish

When the script prints `Open: none` with no `Unconfirmed:` (questions waiting on PM may remain), ask whether the facts are complete. On yes, say "Start a new Opus session on <ticket> for grilling." and stop.
