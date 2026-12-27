---
name: verify
description: Check a prepared topic's facts against the code and ask about the problems as V questions. Use when the user runs verify on a topic after grilling.
---

# Verify

The last check on a topic's facts. Check every fact against the code, ask about what is wrong or missing, and record the answers.

Verify ends with checked facts. What they are used for is the user's call: don't ask what comes next, suggest it or assume it.

If the user also asked for something made from the facts, such as a spec, that is part of the same job, and takes two turns at most: ask the V questions and wait, then record the answers and make it in the same turn. With nothing to ask, make it right away.

A topic is a folder: use the one the user names. Its files are `context.md`, `facts.md`, `out-of-scope.md`, and the questions in `questions.md` and `grilling.md`. Change them only through the script. Never read `prep.js`, only run it. Never read replies.md: it holds answers to the user's own questions, for the user alone.

## 1. Check

Run the script with `< /dev/null`. If it prints `To record:`, `Open:` items or `Unconfirmed:`, tell the user the topic isn't settled, name the items, and ask whether to go on.

Read facts.md, context.md and out-of-scope.md, then check all the facts against the code. Read whatever you need, including read-only git (`log`, `show`, `diff`, `blame`). Look for:

- a fact the code contradicts, or whose `(src: ...)` doesn't support it
- code that changed since the fact was written
- a branch nobody opened: a case, caller or consequence no fact covers
- facts that contradict each other

Never change a fact yourself, not even an obvious mistake. Don't reopen what is out of scope.

## 2. Ask

Each problem becomes one V question. So does a choice the facts don't settle, if the user would notice it in the result. Leave smaller choices to whoever works from the facts.

```
node ~/.claude/skills/fact-prep/prep.js <topic folder> <<'EOF'
@verify
V1 Is the retry cap still 5?
F12 says 5, but the client was changed to 3 last week (src: client/retry.ts:18).
A) 3, as the code has it now
B) 5, and the work restores it
Gap cause: code changed since
-> A, because the change was deliberate (commit 1a2b3c4).
V2 Who sees the retry count?
No fact covers it, and the panel shows every field by default.
Gap cause: branch never opened
-> none
EOF
```

- Number from the script's `Next:`. Recommend when you can; write `-> none` when you can't honestly.
- `Gap cause:` says why the earlier stages missed it, and is one of:
  - `branch never opened`: nobody asked
  - `wrong fact`: it was recorded wrongly
  - `shallow read`: the code was read, but not far enough
  - `code changed since`: it was right when it was written
- Write all the questions in one call. There is one round only.

If there is nothing to ask, write `No problems found.` under `@verify` instead. It records that verify ran.

## 3. Record

The user answers in the files or in chat, then tells you. Read their answers from the script:

- In the files, or "done": run it with `< /dev/null`.
- In chat: pass their message as is, with `--reply` before the topic folder and their message in the heredoc.

Record each answer under `To record:` as a fact ending in its question, `- F40 The cap is 3. (V1) (replaces F12)`. If one asks you something, answer that under `@replies`, as the script says; ask a question it leaves undecided again, under a new number. A question waiting on PM stays open until the answer arrives.

Don't ask a second round; asking an unclear question again doesn't count as one. A doubt that remains after the answers is a warning.

If the user asked for something made from the facts, go on to it now, without waiting for them to tick the new facts. Where it rests on a question still open or waiting on PM, or on a doubt, say so in it at that point, with what you assumed.

## Chat

The user reads the files, so never summarise the questions or the facts. Your message is only the status line the script printed, a link to anything you made from the facts, and warnings: a contradiction between answers, an answer you couldn't place, a doubt that remains after the answers, or a script refusal you couldn't fix. When nothing is open, unconfirmed, waiting on PM or still to record, say that the topic is verified.
