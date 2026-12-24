---
name: grilling
description: Grill the user relentlessly about a plan, decision, or idea until shared understanding. Use when the user wants to stress-test their thinking, or uses any 'grill' trigger phrases. Starts from facts.md if fact-prep built one.
---

Interview the user relentlessly until you reach a shared understanding. Map this as a **design tree**: every decision branches into the decisions that hang off it.

## Reading

The point of this process is to save tokens, so read as little as you can:

- Read facts.md once, at the start of the session. After that you know what you wrote, and the script prints what the user changed.
- Never read questions.md or grilling.md whole. Answered questions are already facts; grep a single number, and only when a fact points to it.
- Never read `prep.js`, only run it. If it misbehaves, show the user its output and stop; don't diagnose it.
- Don't read code, even when another skill, such as domain-modeling, says to check a statement against it. Offer a lookup instead (see Rounds).

## Opening

Grilling works in a topic folder; the topic's name is the folder's name. Use the folder the user names; if they named none, pick a short name and give the folder in your first message.

If the folder has no facts.md, start from its `context.md`, the conversation and the files the user gave you; the answers you record start facts.md. Skip the rest of this section.

Run the script with `< /dev/null` and record its `To record:` in your first call. Read facts.md and the topic's `out-of-scope.md`, so you don't grill what the user ruled out. When a fact citing `(Qn)` or `(Gn)` is unclear, or an earlier session left a question open, read just that question. Skip any preamble.

A weaker model prepared facts.md, and the user reviewed it. Treat it as a draft with gaps: branches it never opened, assumptions it never listed, findings that rest on a shallow read. Finding those gaps is your first job. The facts themselves change only through the user; if you doubt one, ask about it, citing its number.

## Rounds

The **frontier** is every decision whose prerequisites are settled: what you can ask _now_ without guessing at answers you haven't heard. Ask the whole frontier in one round, then wait. Each answer pushes the frontier outward; recompute it and ask the next round. A question that depends on another one still open belongs to a later round.

When a question needs a fact, ask the user. Don't look it up yourself, however quick the lookup seems. Ask it as a grilling question: what you need, the decision it unblocks, where to look if you know, what you'd assume meanwhile and what changes if that's wrong. Options: A) the user checks, B) a Sonnet lookup, C) skip and keep the assumption; recommend one. When the user picks B, dispatch a Sonnet sub-agent that returns only what the answer rests on: `file:line` and a short excerpt, never whole files. Ask nothing that depends on it until it returns.

## Writing

Rounds live in grilling.md, not in chat. Write the topic's files only with the script, one call per message: record the last round's answers and append the next round together. Docs other skills keep, like `CONTEXT.md` and ADRs, are written as those skills say.

```
node ~/.claude/skills/fact-prep/prep.js <topic folder> <<'EOF'
@facts
- F30 Retry state lives in a server table. (G2)
- F31 Retries are capped at 5. (replaces F23)
@grill
G3 What happens to queued retries on deploy?
A) Drop them: simple, but users lose in-flight work
B) Drain them first: safe, but deploys wait
-> B, because lost work breaks the main flow.
G4 Who can change the cap?
Product sets limits elsewhere in this service.
-> Product
G5 Which dashboard shows the retry rate?
-> none
EOF
```

Number new items from the `Next:` in the script's last output; grilling questions start at G1. Recommend when you can. Write `-> none` when you can't honestly: too little to go on, options equally good, or it's the user's preference; a recommendation there anchors the user for no reason. If the script refuses, fix what it names and run it again.

## Answers

Read the user's answers from the script, never from the files:

- They answered in the files, or say "done": run the script with `< /dev/null`.
- They answered in chat: pass their message as is, with `--reply` before the topic folder and their message in the heredoc. If it refuses, show the user its message and wait. If they ask how to answer, run the script with `--format` alone and show its output.

The script handles `pm` and `oos` answers itself. Record everything under `To record:` in your next call:

- `ANSWER`: a fact ending in `(G2)`; if it also overrides a fact, `(G2) (replaces F23)`. Marked `(there was no recommendation to accept)`: ask what they meant.
- `CORRECTION` with the content: a fact with it, ending in `(replaces F23)`. One asking for another look goes to a sub-agent, as above.
- `COMMENT`: if it asks something or wants a response, answer under `@replies` as `F12 <answer>`, one line, in plain words; the user reads it under that fact. Add a fact only if the comment settles or reveals something; never a fact just to explain. Otherwise nothing.
- `(not in facts.md)` or `? unparsed:`: the user's, in a shape the script can't place. Record it if the meaning is plain, otherwise ask.
- Under `Not items, for you to handle:`: the rest of a chat reply. Something ruled out goes under `@oos` in a few words; a question sent to the PM goes under `@pm` as its number alone. Act on the rest if its meaning is plain, otherwise ask.
- `PM reply unclear`: show it to the user as printed; they decide whether to ask the PM again or answer it themselves.
- A question an earlier answer made moot: a fact saying why, ending in its number.

Leave branches that depend on a question waiting on PM open; the PM's answer arrives later as an ordinary answer.

## Chat

The user reads the files, so never summarise what is in them: not what you read, found, recorded or asked. After a round, your message is only:

1. The status line the script printed.
2. Whether you would have more questions if the user accepted every recommendation: "If you accept every recommendation: no more questions." or "...: more questions would follow."
3. Warnings, if any. A warning is only for a contradiction between answers, an answer you couldn't place, or a script refusal you couldn't fix. Nothing else counts, however useful it seems.

## Done

The session is done when the frontier is empty: every branch visited, nothing silently assumed, and the script prints `Open: none` with no `Unconfirmed:` (questions waiting on PM may remain). Act on the results only after the user confirms you have reached a shared understanding.

When wayfinder resolves a ticket, its `## Answer` is the decision in a line or two plus a link to the topic's `facts.md`. Don't copy facts.md into the ticket.

## Headless runs

When the prompt says `Headless run`, a command started you and nobody can answer in chat:

- Return the structured result instead of a message: `more_questions` is point 2 above, `warnings` is point 3. An empty list means there is nothing beyond the files.
- Never ask anything outside the files. A question for the user goes through the script; what you would ask them in chat about an answer is a warning.
- Don't ask whether you have reached a shared understanding or whether to move on. The user decides that with the command.
- Use Bash only to run the script, as a call of its own. Read and search with Read, Grep and Glob, never with `ls`, `cat`, `find` or other shell commands, which may be refused.
- A refusal covers that one command, even when it says Bash was denied. The script is always allowed, so run it and finish the round. Don't look for a way around the refusal; if the action would have settled something, ask it as a question.
- Leave files starting with a dot alone; the command keeps its own notes there.
- The Sonnet lookup is the `lookup` agent; no other agent is available.
