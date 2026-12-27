---
name: fact-prep
description: Build facts.md and questions.md for a topic, before grilling.
---

# Fact prep

Lay out what is true and what you are assuming about a topic, so a wrong premise is caught before work is built on it. Don't design anything: how to build it is decided in grilling, which starts from your facts. The user reads every line you write, so don't repeat any of it in chat.

A topic is a folder, and its name is the folder's name. Use the folder the user names; if they named none, pick a short name and say which folder you made. All the topic's files live in it, except `pm-questions.md` and `pm-inbox.md`, which are shared by the topics in the folder above. `context.md`, if it exists, says what the topic is about and what else to read. If facts.md exists, read it first.

## Reading

The point of this process is to save tokens, so read as little as you can:

- Read facts.md once, at the start of the session. After that you know what you wrote, and the script prints what the user changed.
- Never read questions.md or grilling.md whole. Answered questions are already facts; when you need one item, grep its number.
- Never read replies.md: it holds answers to the user's own questions, for the user alone.
- Never read `prep.js`, only run it. If it misbehaves, show the user its output and stop; don't diagnose it.
- In the code, search first, then read only the lines you need, not whole files.

## Writing

Write only with the script, one call per message. Never change the files any other way.

```
node ~/.claude/skills/fact-prep/prep.js <topic folder> <<'EOF'
@facts
- F20 The retry cap resets on login. (Q2) (replaces F9)
- F21 Retries live in the client. (Q4)
- F22 Auth tokens expire after 1h. (src: config/auth.ts:40-45)
- F23 Retries are per-user. (replaces F12)
@questions
Q6 Which uploads does "failed uploads" mean?
A) Only those the server rejected
B) Also those cut off by a lost connection
-> B, because the ticket's example is a dropped connection.
Q7 Which retry cap is right?
The ticket says 5, docs/uploads.md says 3.
-> none
@replies
F9 A store is the code that reads and writes the database.
Q5 A cap per user is the usual choice.
@oos
Bulk retry UI
EOF
```

Include only the sections you need, and keep `'EOF'` quoted. Number new items from the `Next:` in the script's last output; a new topic starts at F1 and Q1. The script boxes facts and formats questions; if it refuses, fix what it names and run it again.

### Facts

One line each, specific, and could be proven wrong. If your reading of the goal is non-trivial, make it F1. Never restate a fact.

- From a lookup: cite it, `(src: file:lines)`.
- Something the work would reuse or change doesn't exist: say so and cite the search, `No shared retry helper. (src: grep retry, backoff in src/)`. Search at least two likely names first.
- Existing code the work should copy: name the closest example, `Closest pattern for a capped retry: upload client. (src: upload/client.ts:40-62)`. One per kind of change, none if nothing is close.
- Recording an answer: end in its question, `(Q6)`.
- Replacing a fact, only on the user's correction or answer: end in `(replaces F12)`, last on the line. An answer that also replaces a fact carries both: `(Q6) (replaces F12)`.
- An assumption, something likely that you didn't or couldn't look up: start it with `Assumed:`, as in `Assumed: only signed-in users can upload.` Only if getting it wrong would cost rework or a wrong result. Assume things about the goal and what exists, never how it will be built.
- What a later design choice will turn on, such as a limit, a dependency or how it works today: state it, without saying what to choose or whether it is good.

### Questions

Ask only what the user knows and neither the context nor a lookup can tell you: what they mean, what is included, which of two conflicting sources is right, a constraint nobody wrote down. If one answer is likely, write it as an assumption instead. No questions at all is fine.

Never ask how to build it: structure, layers, libraries, where something should live, how it should behave when nobody has said. Those belong to grilling, even when the context lists them as open. If you can't tell whether a question is about the design, leave it out. When the user asks you for such a recommendation, say it is left for grilling: under a question as a fact, `Left for grilling. (Q4)`; under a fact with `@replies`. When the user states a design decision themselves, record it.

A `Q<n> <title>` line, body lines (`A)`, `B)` for options the user must weigh), then one `-> ` line. Recommend when you can, so "yes" is a full answer. Write `-> none` when you can't honestly: too little to go on, options equally good, or it's the user's preference.

## Reading answers

Read the user's answers from the script, never from the files:

- They answered in the files, or say "done": run the script with `< /dev/null`.
- They answered in chat: pass their message as is, with `--reply` before the topic folder and their message in the heredoc. If it refuses, show the user its message and wait. If they ask how to answer, run the script with `--format` alone and show its output.

The script handles `pm` and `oos` answers itself. Record everything under `To record:` in your next call, the way the script says below it. When a correction asks for another look, look, then write what you found with its `(src: ...)`.

## Chat

The user reads the files, so never summarise what is in them: not what you read, found, recorded or asked. After a round, your message is only:

1. The status line the script printed.
2. Whether you would have more questions if the user accepted every recommendation: "If you accept every recommendation: no more questions." or "...: more questions would follow."
3. Warnings, if any. A warning is only for a contradiction between answers, an answer you couldn't place, or a script refusal you couldn't fix. Nothing else counts, however useful it seems.

If you added facts, or questions are open, or facts are unconfirmed, end your turn. Otherwise keep reading and looking up.

## Finish

When the script prints `Open: none` with no `Unconfirmed:` (questions waiting on PM may remain), ask whether the facts are complete. On yes, say "Start grilling <topic> in a new session." and stop.

## Headless runs

When the prompt says `Headless run`, a command started you and nobody can answer in chat:

- Return the structured result instead of a message: `more_questions` is point 2 above, `warnings` is point 3. An empty list means there is nothing beyond the files.
- Never ask anything outside the files. A question for the user goes through the script; what you would ask them in chat about an answer is a warning.
- Don't ask whether the facts are complete or whether to move on. The user decides that with the command.
- Use Bash only to run the script, as a call of its own. Read and search with Read, Grep and Glob, never with `ls`, `cat`, `find` or other shell commands, which may be refused.
- A refusal covers that one command, even when it says Bash was denied. The script is always allowed, so run it and finish the round. Don't look for a way around the refusal; if the action would have settled something, ask it as a question.
- Leave files starting with a dot alone; the command keeps its own notes there.
