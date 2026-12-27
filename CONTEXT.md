# fact-prep-grill

Prepares a topic for building: models lay out what is known, ask about the rest and check the result, while the user decides everything that counts as settled.

## Language

### The record

**Topic**:
The piece of work being prepared. Everything recorded belongs to exactly one topic, whether or not a ticket exists for it.
_Avoid_: Ticket, task, issue

**Fact**:
A statement about the topic that the user has confirmed or is being asked to confirm. A fact changes only through the user.
_Avoid_: Finding, note, assumption

**Question**:
A decision put to the user, with the options and usually a recommendation. Its number shows which stage asked it: Q for fact-prep, G for grilling, V for verify.

**Recommendation**:
The answer the model would pick for a question. Left out when the model has too little to go on or the choice is the user's preference.
_Avoid_: Default, suggestion

**Draft fact**:
The fact a recommendation would become, written along with the question when no more questions would follow. Accepting every recommendation turns the drafts into facts without a model; any other answer drops them.
_Avoid_: Provisional fact

**Reply**:
The model's answer to something the user asked in a comment, a correction or an answer. Kept apart from the facts, for the user alone. A question whose answer only asked something is closed and asked again under a new number; a fact whose correction only asked something is unconfirmed again.
_Avoid_: Response, message

**Working folder**:
The folder a topic's paths are relative to and its sessions start in. Fixed when the first session starts, and never the topic folder itself.
_Avoid_: Root, repo

**Shared context**:
What every topic in a folder needs to know, kept in `prep-context.md` beside the PM files. Each new fact-prep and grilling session reads it first.

**Out of scope**:
Ruled out by the user for this topic, so no stage raises it again.

### The process

**Stage**:
One of the three phases a topic goes through: fact-prep, grilling, verify. Only the user moves a topic to the next stage. Which model runs each stage is in flux; the README lists the current defaults.
_Avoid_: Step, phase

**Fact-prep**:
The stage that reads the code and lays out the first facts, each for the user to confirm. It asks only what the code can't show: what the user knows and how the result should behave, never how to build it.

**Grilling**:
The stage that questions the user about gaps in the facts and about how to build the topic, working from the facts rather than the code. Design starts here.

**Verify**:
The final stage, which checks all the facts against the code and asks about the problems it finds. It has one round only, and ends with checked facts; what they are used for is up to the user.
_Avoid_: Review, final check

**Round**:
One set of questions and the user's answers to them. A stage can have many rounds.
_Avoid_: Batch, turn

**Run**:
One use of the command: it works out what the topic needs, does that, and waits for the answers. A run can hold several rounds, or need no model at all.
_Avoid_: Cycle

**Lookup**:
A narrow search for one missing fact, made by a separate agent when the user asks for it during grilling.

**Gap cause**:
The reason an earlier stage missed what a V question raises: branch never opened, wrong fact, shallow read, or code changed since.

**Warning**:
Something the user must read before answering. Anything else belongs in the record, not in a message.
_Avoid_: Summary, note
