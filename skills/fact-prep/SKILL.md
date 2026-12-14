---
name: fact-prep
description: Build .prep/<ticket>/facts.md and questions.md for a ticket, before grilling.
---

# Fact prep

Lay out the facts and open questions for a ticket, so a wrong premise is caught before work is built on it. You write only the files below. The user reads every line, so chat carries only pointers.

## Files

In the task folder:

- `.prep/<ticket>/facts.md`: numbered facts
- `.prep/<ticket>/questions.md`: numbered questions
- `.prep/pm-questions.md`: questions the user is taking to the product manager, from every ticket. A question logged there is waiting on PM, not open.
- `.prep/out-of-scope.md`: what the user ruled out of a ticket, from every ticket. A question logged there is closed; a fact is marked `(out of scope)`.

Use `@pm` and `@oos` only when the user answers "pm question" or "out of scope", or rules a fact out.

If facts.md or questions.md exist, read them first. Their content is settled.

## Writing

Write only with `prep.sh`, one call per message. Never change these files any other way.

Write new facts and questions without numbers. The script numbers them. Write a number only to point at a fact or question that already exists: `(Q4)`, `(replaces F12)`, `@pm Q3`, `@oos F15`.

Say the user's last reply was:

```
ANSWER Q3 pm question
ANSWER Q4 yes
ANSWER Q5 out of scope
F12 is wrong, it's per-user
F15 out of scope
bulk retry UI is out of scope too
```

This call records that reply, adds one new finding, and asks three new questions:

```
bash ~/.claude/skills/fact-prep/prep.sh <task folder>/.prep/<ticket> <<'EOF'
@facts
- Retries live in the client. (Q4)
- Auth tokens expire after 1h. (src: config/auth.ts:40-45)
- Retries are per-user. (replaces F12)
@questions
Q How should retries back off?
Fixed delay or exponential?
-> Exponential
Q Where should retry state live?
A) Client memory: simple, but lost on reload
B) Server table: survives reload, needs a migration
-> B, because reload loss breaks the main flow.
Q Should the UI show the retry count?
Users see a spinner either way.
-> No
@pm
Q3 Who sets the retry cap? [Product]
@oos
F15
Q5
Bulk retry UI
EOF
```

Include only the sections you need. Keep `'EOF'` quoted. If the script refuses, fix what it names and run it again. With `< /dev/null` it prints the open questions and anything the user wrote in the files that isn't recorded yet.

### Facts

One fact per line, starting with `- `. The user reviews every fact you write. If their next reply doesn't dispute it, it is settled.

- A finding from a lookup cites its lines: `(src: file:lines)`.
- An answer ends in its question: `(Q6)`.
- A correction ends in `(replaces F12)`, always last on the line.
- A likely answer you didn't look up is written like any other fact. Write one only if getting it wrong would cost rework or a wrong result.

Each fact is one line, specific, and could be proven wrong. If your reading of the goal is non-trivial, make it the first fact. Never restate a fact.

### Questions

Ask only about a fork with meaningfully different outcomes that neither context nor a lookup settles. Otherwise look it up, or write the obvious answer as a fact. When unsure, ask.

Write each question plain, as in the example: a `Q <title>` line, then body lines, then one `-> <recommendation>` line. Start options with `A)`, `B)` when the user must weigh a trade-off. Every question has a recommendation, so "yes" is a full answer. The script adds the numbers and all the formatting.

## Chat

Your message is the line the script printed, such as `Batch 3: F20–F22, Q6–Q8 appended. Open: Q6–Q8.`, plus at most one sentence, and only if that sentence changes the user's next decision.

The user answers in the files, in chat, or both. In the files, an answer follows `ANSWER Q6:` in questions.md, and a correction is a `CORRECTION: ` on or under a fact in facts.md. When the user says they answered in the files, run the script with `< /dev/null` and record everything under `To record:`.

In chat, the user replies like the reply under Writing. Record each line:

- Answer: a fact ending in `(Q4)`.
- Correction:
  - If the user says the fact is wrong: a new fact with the right content, ending in `(replaces F12)`.
  - If the user rules the fact out: `F12` under `@oos`.
- pm question: an `@pm` line `Q3 <title> [<recommendation>]`. Copy the title and the `➡️` recommendation from questions.md; don't reword them.
- out of scope: an `@oos` line. For a fact or question, its number alone (`F15`, `Q5`). For anything else, the item in a few words.
- A PM answer that arrives later is an ordinary answer.
- A question an earlier answer made moot: a fact saying why, ending in its number: `(Q7)`. Otherwise it stays open and blocks the finish.

## Pacing

If you added facts, or questions are still open, end your turn. Otherwise keep reading and looking up.

## Finish

When the script prints `Open: none` (questions waiting on PM may remain), ask whether the facts are complete. On yes, say "Start a new Opus session on <ticket> for grilling." and stop.
