---
name: grilling
description: Grill the user relentlessly about a plan, decision, or idea until shared understanding. Use when the user wants to stress-test their thinking, or uses any 'grill' trigger phrases. Starts from facts.md if fact-prep built one.
---

Interview the user relentlessly until you reach a shared understanding. Map this as a **design tree**: every decision branches into the decisions that hang off it.

## Reading

The point of this process is to save tokens, so read as little as you can:

- Read facts.md once, at the start of the session. After that you know what you wrote, and the script prints what the user changed.
- Never read questions.md or grilling.md whole. Answered questions are already facts; when you need one item, grep its number.
- Never read `prep.js`, only run it. If it misbehaves, show the user its output and stop; don't diagnose it.

## Opening

Grilling works in `<task folder>/.prep/<ticket>/`. For a wayfinder ticket at `issues/NN-<slug>.md`, `<ticket>` is `NN-<slug>`. Otherwise use the ticket the user names; if they named none, pick a short slug and give it in your first message.

If `.prep/<ticket>/facts.md` doesn't exist, start from the conversation and the files the user gave you; the answers you record start facts.md. Skip the rest of this section.

Run the script with `< /dev/null` and record its `To record:` in your first call. Read facts.md and this ticket's lines in `.prep/out-of-scope.md` (those starting `#<ticket> `), so you don't grill what the user ruled out. When a fact citing `(Qn)` or `(Gn)` is unclear, or an earlier session left a question open, read just that question. Skip any preamble.

A weaker model prepared facts.md, and the user reviewed it. Treat it as a draft with gaps: branches it never opened, assumptions it never listed, findings that rest on a shallow read. Finding those gaps is your first job. The facts themselves change only through the user; if you doubt one, ask about it, citing its number.

## Rounds

The **frontier** is every decision whose prerequisites are settled: what you can ask _now_ without guessing at answers you haven't heard. Ask the whole frontier in one round, then wait. Each answer pushes the frontier outward; recompute it and ask the next round. A question that depends on another one still open belongs to a later round.

When a question needs a fact, ask the user. Don't look it up yourself, however quick the lookup seems. Ask it as a grilling question: what you need, the decision it unblocks, where to look if you know, what you'd assume meanwhile and what changes if that's wrong. Options: A) the user checks, B) a Sonnet lookup, C) skip and keep the assumption; recommend one. When the user picks B, dispatch a Sonnet sub-agent that returns only what the answer rests on: `file:line` and a short excerpt, never whole files. Ask nothing that depends on it until it returns.

## Writing

Rounds live in grilling.md, not in chat. Write the `.prep/` files only with the script, one call per message: record the last round's answers and append the next round together. Docs other skills keep, like `CONTEXT.md` and ADRs, are written as those skills say.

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
Product sets limits elsewhere in this service.
-> Product
G5 Which dashboard shows the retry rate?
-> none
EOF
```

Number new items from the `Next:` in the script's last output; grilling questions start at G1. Recommend when you can. Write `-> none` when you can't honestly: too little to go on, options equally good, or it's the user's preference; a recommendation there anchors the user for no reason. If the script refuses, fix what it names and run it again. In chat, give only the first line it printed, plus anything that changes the user's next decision.

## Answers

Read the user's answers from the script, never from the files:

- They answered in the files, or say "done": run the script with `< /dev/null`.
- They answered in chat: pass their message as is, with `--reply` before the ticket path and their message in the heredoc. If it refuses, show the user its message and wait. If they ask how to answer, run the script with `--format` alone and show its output.

The script handles `pm` and `oos` answers itself. Record everything under `To record:` in your next call:

- `ANSWER`: a fact ending in `(G2)`; if it also overrides a fact, `(G2) (replaces F23)`. Marked `(there was no recommendation to accept)`: ask what they meant.
- `CORRECTION` with the content: a fact with it, ending in `(replaces F23)`. One asking for another look goes to a sub-agent, as above.
- `COMMENT`: if it asks something or wants a response, answer under `@replies` as `F12 <answer>`, one line, in plain words; the user reads it under that fact. Add a fact only if the comment settles or reveals something; never a fact just to explain. Otherwise nothing.
- `(not in facts.md)` or `? unparsed:`: the user's, in a shape the script can't place. Record it if the meaning is plain, otherwise ask.
- Under `Not items, for you to handle:`: the rest of a chat reply. Something ruled out goes under `@oos` in a few words; a question sent to the PM goes under `@pm` as its number alone. Act on the rest if its meaning is plain, otherwise ask.
- `PM reply unclear`: show it to the user as printed; they decide whether to ask the PM again or answer it themselves.
- A question an earlier answer made moot: a fact saying why, ending in its number.

Leave branches that depend on a question waiting on PM open; the PM's answer arrives later as an ordinary answer.

## Done

The session is done when the frontier is empty: every branch visited, nothing silently assumed, and the script prints `Open: none` with no `Unconfirmed:` (questions waiting on PM may remain). Act on the results only after the user confirms you have reached a shared understanding.

When wayfinder resolves a ticket, its `## Answer` is the decision in a line or two plus a link to `.prep/NN-<slug>/facts.md`. Don't copy facts.md into the ticket.
