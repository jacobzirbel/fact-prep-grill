---
name: verify
description: Check a prepared topic's facts against the code, ask about the problems as V questions, and write its spec.md. Use when the user runs verify on a topic after grilling.
---

# Verify

The last check before the spec is written. Check every fact against the code, ask about what is wrong or missing, then write the spec, all in this session.

A topic is a folder: use the one the user names. Its files are `context.md`, `facts.md`, `out-of-scope.md`, and the questions in `questions.md` and `grilling.md`. `spec.md` is the only one you write directly; everything else goes through the script. Never read `prep.js`, only run it. Never read replies.md: it holds answers to the user's own questions, for the user alone.

## 1. Check

Run the script with `< /dev/null`. If it prints `To record:`, `Open:` items or `Unconfirmed:`, tell the user the topic isn't settled, name the items, and ask whether to go on.

Read facts.md, context.md and out-of-scope.md, then check all the facts against the code. Read whatever you need, including read-only git (`log`, `show`, `diff`, `blame`). Look for:

- a fact the code contradicts, or whose `(src: ...)` doesn't support it
- code that changed since the fact was written
- a branch nobody opened: a case, caller or consequence no fact covers
- facts that contradict each other

Never change a fact yourself, not even an obvious mistake. Don't reopen what is out of scope.

## 2. Ask

Each problem becomes one V question. So does a choice the facts don't settle, if the user would notice it when using the result. Make smaller choices yourself and list them in the spec.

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

## 3. Write spec.md

Write it now, before the user answers, as if they accept every recommendation. For a question without one, pick the likeliest answer and say in the spec that you picked it.

Write for someone who builds from the spec alone: the problem, what is built and how it behaves, how it is tested, and what is out of scope. Refer to facts by number, like `(F12)`. End with "Smaller choices", a short list of the ones you made yourself.

**Tags.** Every part that depends on a V question carries its number, like `(V1)`. Keep each such part in as few places as possible, ideally one, so that a different answer means editing only the tagged parts.

**Holding the spec back.** Do this only when a question is so big that a different answer would mean a different spec, not an edit. Write the V questions, say which one is blocking, and write the spec after the user answers.

**No problems found.** Write the spec without tags. There is then no verify.md.

## 4. Finish

The user answers in the files or in chat, then tells you. Read their answers from the script:

- In the files, or "done": run it with `< /dev/null`.
- In chat: pass their message as is, with `--reply` before the topic folder and their message in the heredoc.

Record each answer under `To record:` as a fact ending in its question, `- F40 The cap is 3. (V1) (replaces F12)`. If one asks you something, answer that under `@replies`, as the script says; a question it leaves undecided reopens and keeps its tag. Then edit the tagged parts whose answer differs from what you assumed, and remove the tags as their questions close. A spec without tags is final. A question waiting on PM keeps its tag until the answer arrives.

Don't ask a second round. Doubts that remain after the answers go in the spec under "Open points".

## Chat

The user reads the files, so never summarise the questions or the spec. After writing, your message is only the status line the script printed, a link to `spec.md` or the number of the question holding it back, and warnings: a contradiction between answers, an answer you couldn't place, or a script refusal you couldn't fix. When the last tag is gone, say that the spec is final.
