# Fact Prep

Review a topic's files one item at a time.

A topic is any folder in the workspace with a `facts.md`, `grilling.md` or `verify.md`. Run
**Prep: Review topic** from a file in one, or from anywhere to pick a topic.
The panel has three tabs:

- **Replies**: what the model answered when you asked something in an answer, a comment or a
  correction, all on one page. New ones are on top until you click `Got it`, which goes on to what is
  still to confirm or answer. The panel opens here when there are new replies, and comes back here when
  some arrive and nothing is left to do in the tab you are on.
- **Facts**: confirm a fact (with an optional comment) or send a correction. A confirmed fact can
  be unticked or get another comment. Each fact is labelled by where it came from: `from code`
  (it cites `(src: ...)`), `your answer` (it cites `(Qn)`, `(Gn)` or `(Vn)`), `your
  correction` (only `(replaces Fn)`), or `model claim` (no citation).
- **Questions**: open questions from `questions.md`, `grilling.md`, then `verify.md`. A V question
  also says why the earlier stages missed it. Write an answer, or
  mark it a PM question or out of scope. If the question has lettered options, a button for each
  (A, B, C) fills the answer box with that option, to edit or save; the recommended one is marked.
  Otherwise, `Use recommendation` fills the box with the recommendation. A closed question shows
  its answer. A draft fact is shown under the recommendation; it is recorded as is if you accept
  every recommendation.

A fact that starts with `[name] ` is in that group. Its card shows the name as a heading, with the
fact's place in the group, such as `auth · 2 of 5`. Keep a group's facts together when writing them.

Prev/Next walk the latest batch plus anything still pending from earlier batches. The panel opens
on the first pending item and moves to the next one after each confirm, correction or answer.

File paths that exist, such as those in `(src: main.go:400-412)`, are links: they open beside the
panel with the cited lines selected (a folder is shown in the Explorer). Paths are looked up from
the topic folder upward to the repository root, then from the workspace folders. URLs are links
too.

Hover a fact or question number, such as the `F9` in `(replaces F9)`, to read what it refers to.

Replies are kept in `replies.md`, never as facts. If your answer only asked something, or said the
question wasn't clear, the question is asked again under a new number, which the reply names.

Under the card, `To record` shows what the model hasn't recorded yet. The status bar shows the
topic's status line. Both come from `prep.js --peek`, which changes nothing.

Settings: `factPrep.nodePath` (Node 18+; empty runs prep.js with VS Code's own runtime, so no
Node install is needed) and `factPrep.scriptPath` (default `~/.claude/skills/fact-prep/prep.js`).
