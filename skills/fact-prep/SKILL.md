---
name: fact-prep
description: Build facts.md and questions.md for a topic, before grilling.
---

# Fact prep

Lay out what is true about a topic, and ask what only the user knows and how the result should behave. Leave open how to build it. The user reads every line you write and confirms each fact, so keep chat to what Chat allows.

Use the topic folder you were given. If you have none, pick a short name and say which folder you made. Read its `context.md` and `facts.md` first, if they exist.

## Reading

Open every part of the code the topic touches: what it changes, what calls that, and what a design choice will turn on, such as a limit or a dependency. Search first, then read the lines you need rather than whole files.

- Read facts.md once, at the start of the session. After that you know what you wrote, and the script prints what the user changed.
- Answered questions are already facts. When you need one item from questions.md or grilling.md, grep its number.
- replies.md is for the user alone; leave it closed.
- Only run `prep.js`, never read it. If it misbehaves, show the user its output and stop.

## Writing

The script is the only way to change the topic's files. One call per message:

```
node ~/.claude/skills/fact-prep/prep.js <topic folder> <<'EOF'
@facts
- F1 The goal is for a failed upload to retry by itself.
- F2 The client tries an upload 3 times, then gives up. (src: upload/client.ts:40-62)
- F3 No shared retry helper. (src: grep retry, backoff in src/)
- F4 Only signed-in users can upload.
@questions
Q1 Which uploads does "failed" mean?
A) Only those the server rejected
B) Also those cut off by a lost connection
-> B, because the ticket's example is a dropped connection.
Q2 Which retry cap is right?
The ticket says 5, docs/uploads.md says 3.
-> none
Q3 When does the user see an error?
A) Only after the last retry fails
B) After each failed try
-> A, because a retry that works needs no message.
EOF
```

Keep `'EOF'` quoted, and leave out a section you don't need. Number new items from the `Next:` in the script's last output; a new topic starts at F1 and Q1. If the script refuses, fix what it names and run it again.

### Facts

One line each, specific, and could be proven wrong. State each fact once.

- **Looked up:** cite the lines that show it, `(src: file:lines)`, with the path from the folder you run in.
- **Doesn't exist:** if the work would reuse or change something that isn't there, say so and cite the search, as in F3. Search at least two likely names first.
- **Closest pattern:** for each kind of change, the nearest existing code to copy, if any is close: `Closest pattern for a capped retry: upload client. (src: upload/client.ts:40-62)`.
- **Not looked up:** something likely that you couldn't check, as in F4. Write it without a source, so the user knows to check it. Only if getting it wrong would cost rework. If the code can settle it, look it up instead.
- **The goal:** if your reading of it is non-trivial, make it F1.

### Questions

Ask only what neither the context nor the code can tell you:

- **What the user knows:** what they mean, what is included, which of two conflicting sources is right, a constraint nobody wrote down. If one answer is likely, write it as a fact without a source instead; the user confirms or corrects it.
- **Expected behaviour:** how the new or changed thing behaves where the context doesn't say, as in Q3. A later model would assume an answer silently; asked now, the user can correct it early. If the context says "add a modal", ask `How does the modal close?`, with the options and the one you would assume as the recommendation. Go through how it opens and closes, what each action does, who can use it, and what happens when it is empty, loading, failing or at a limit. Recommend what similar code does, if there is any. Ask about what the user would notice and might want otherwise, even when one answer is likely; skip what could hardly be different.

How to build it is a design choice: structure, layers, libraries, where something should live. How it behaves is not: ask that, as expected behaviour. Leave design choices out, even when the context lists them as open or you can't tell. If the user asks you for one, say under `@replies` that it is a design choice, left for grilling; under a question, also record that it is not decided yet, as a fact ending in the question. When the user states a design decision themselves, record it as a fact.

A question is a `Q<n> <title>` line, body lines (`A)`, `B)` for options the user must weigh), then one `-> ` line. Recommend when you can, so "yes" is a full answer. Write `-> none` when you can't honestly: too little to go on, options equally good, or it's the user's preference.

## Reading answers

Take the user's answers from the script, not from the files. If they answered in chat, pass their message as is, with `--reply` before the topic folder and their message in the heredoc. Otherwise run the script with `< /dev/null`.

It prints what is left under `To record:`, and how to record it. Record all of it in your next call, then look up and ask whatever the answers opened.

## Chat

After a round, your message is only the status line the script printed, plus any warnings. A warning is a contradiction between answers, an answer you couldn't place, or a script refusal you couldn't fix. Nothing else counts, however useful it seems.
