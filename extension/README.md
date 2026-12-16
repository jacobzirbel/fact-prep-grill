# Fact Prep

Review a ticket's `.prep/` files one item at a time.

Run **Prep: Review ticket** from a file in `.prep/<ticket>/`, or from anywhere to pick a ticket.
The panel has two tabs:

- **Facts**: confirm a fact (with an optional comment) or send a correction. A confirmed fact can
  be unticked or get another comment. Each fact is labelled by where it came from: `from code`
  (it cites `(src: ...)`), `your answer` (it cites `(Qn)` or `(Gn)`), `your
  correction` (only `(replaces Fn)`), or `model claim` (no citation).
- **Questions**: open questions from `questions.md`, then `grilling.md`. Write an answer, start
  from the recommendation, or mark it a PM question or out of scope. A closed question shows its
  answer.

Prev/Next walk the latest batch plus anything still pending from earlier batches. The panel opens
on the first pending item and moves to the next one after each confirm, correction or answer.

Under the card, `To record` shows what the model hasn't recorded yet. The status bar shows the
ticket's status line. Both come from `prep.js --peek`, which changes nothing.

Settings: `factPrep.nodePath` (Node 18+; empty runs prep.js with VS Code's own runtime, so no
Node install is needed) and `factPrep.scriptPath` (default `~/.claude/skills/fact-prep/prep.js`).
