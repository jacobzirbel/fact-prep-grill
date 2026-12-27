#!/usr/bin/env bash
# Smoke test for prep.js: runs one ticket through a throwaway git repo and
# checks every line the script prints. The test needs bash (macOS's
# own and Git Bash work); prep.js itself needs only Node 18+.
#
#   bash test/smoke.sh                                   # runs prep.js
#   bash test/smoke.sh node path/to/prep.js              # runs any command
set -euo pipefail
export PREP_COMMIT=1 # commits are off by default; the test checks them

repo="$(cd "$(dirname "$0")/.." && pwd)"
if [[ $# -eq 0 ]]; then set -- node "$repo/skills/fact-prep/prep.js"; fi
cmd=()
for a in "$@"; do # paths are taken from where you ran this; the test runs elsewhere
  if [[ -e $a ]]; then a="$(cd "$(dirname "$a")" && pwd)/$(basename "$a")"; fi
  cmd+=("$a")
done
tmp=$(mktemp -d)
real=("${cmd[@]}")
# Most checks leave out the rules under "How to record:"; those have their own.
short() {
  local code=0
  "${real[@]}" "$@" > "$tmp/short.out" || code=$?
  sed '/^How to record:$/,$d' "$tmp/short.out"
  return $code
}
cmd=(short)
trap 'rm -rf "$tmp"' EXIT
cd -P "$tmp" # the real path, as node reports it
git init -q
git config user.name smoke
git config user.email smoke@example.invalid

fail=0
check() { # check <label> <expected> <actual>
  if [[ $2 == "$3" ]]; then
    echo "ok   $1"
  else
    fail=1
    printf 'FAIL %s\n--- expected\n%s\n--- actual\n%s\n---\n' "$1" "$2" "$3"
  fi
}
# sed -i, whose syntax differs between GNU and macOS.
sub() { sed "$1" "$2" > "$tmp/sub.out" && cat "$tmp/sub.out" > "$2"; }
prep() { "${cmd[@]}" .prep/T1; }
# What a call that writes questions prints after its status line.
offer() { # offer <question number>...
  printf 'Would you have no more questions if the user accepted every recommendation? Then call once more, with the fact each one would become:\n@drafts\n'
  printf '%s <fact>\n' "$@"
  printf 'Write each as under @facts, but without a number or (%s); it may end in (replaces Fn). Leave this out if more questions would follow, or if a recommendation is something still to be looked up.' "$1"
}

# 1. First batch.
out=$(prep <<'EOF'
@facts
- F1 First fact.
- F2 Second fact.
@questions
Q1 First question?
-> Yes
EOF
)
check "batch 1" "Batch 1: F1–F2, Q1 appended. Open: Q1. Unconfirmed: F1–F2. Next: F3, Q2, G1, V1." "$out"

# 2. The user ticks F1, answers Q1, corrects F2, comments on F1.
sub 's/^- \[ \] \*\*F1\*\*/- [x] **F1**/' .prep/T1/facts.md
sub 's/^ANSWER Q1:$/ANSWER Q1: yes, first/' .prep/T1/questions.md
printf 'CORRECTION F2: it is the third fact\nCOMMENT F1: also true on Tuesdays\n' >> .prep/T1/facts.md
before=$(cat .prep/T1/facts.md)
out=$("${cmd[@]}" --peek .prep/T1 <<< $'@facts\n- F3 Ignored by peek.')
expected='Open: Q1. Next: F3, Q2, G1, V1.
To record:
F2 CORRECTION: it is the third fact
F1 COMMENT: also true on Tuesdays
Q1 ANSWER: yes, first'
check "peek shows the comment" "$expected" "$out"
check "peek ignores stdin and changes nothing" "$before" "$(cat .prep/T1/facts.md)"
check "peek on a ticket with no files prints nothing" "" "$("${cmd[@]}" --peek .prep/T9)"
out=$(prep < /dev/null)
check "status matches peek exactly" "$expected" "$out"

# 3. The comment prints once.
out=$(prep < /dev/null)
check "comment prints once" 'Open: Q1. Next: F3, Q2, G1, V1.
To record:
F2 CORRECTION: it is the third fact
Q1 ANSWER: yes, first' "$out"

# 4. The model records it all.
out=$(prep <<'EOF'
@facts
- F3 Third fact. (replaces F2)
- F4 First question answered. (Q1)
@grill
G1 First grilling question?
-> No
EOF
)
check "batch 2" "Batch 2: F3–F4, G1 appended. Struck F2. Open: G1. Unconfirmed: F3–F4. Next: F5, Q2, G2, V1.
$(offer G1)" "$out"

# 5. A fact ruled out of scope leaves Unconfirmed.
out=$(prep <<'EOF'
@oos
F3
EOF
)
check "out of scope" "F3 out of scope. Open: G1. Unconfirmed: F4. Next: F5, Q2, G2, V1." "$out"

# 6. The script refuses a boxed fact and writes nothing.
if out=$(prep 2>&1 <<'EOF'
@facts
- [ ] Boxed fact.
EOF
); then out="(accepted)"; fi
check "refuses a box" "prep.js: leave out the checkbox; prep.js adds it: - [ ] Boxed fact." "$out"

# 6b. The script refuses missing or wrong numbers, and says which is next.
refused() { # refused <label> <expected error> <batch>
  local out
  if out=$(prep 2>&1 <<< "$3"); then out="(accepted)"; fi
  check "$1" "$2" "$out"
}
refused "refuses an unnumbered fact" "prep.js: a fact line must look like '- F5 <fact>', got: - No number." \
  $'@facts\n- No number.'
refused "refuses a skipped fact number" "prep.js: facts must continue from F5, got F7" \
  $'@facts\n- F7 Skipped ahead.'
refused "refuses a repeated fact number" "prep.js: facts must continue from F6, got F5" \
  $'@facts\n- F5 Fine.\n- F5 Repeated.'
refused "refuses an unnumbered question" "prep.js: number each question; the next is Q2: Q No number?" \
  $'@questions\nQ No number?\n-> Yes'
refused "refuses a skipped question number" "prep.js: questions must continue from G2, got G3" \
  $'@grill\nG3 Skipped?\n-> Yes'
refused "refuses @oos on a fact replaced in the same batch" \
  "prep.js: F4 is replaced in this batch; put its replacement in @oos instead" \
  $'@facts\n- F5 New. (replaces F4)\n@oos\nF4'
refused "refuses a fact twice in @oos" "prep.js: @oos names F4 twice" $'@oos\nF4\nF4'
refused "refuses a question twice in @oos" "prep.js: @oos names G1 twice" $'@oos\nG1\nG1'
refused "refuses a question in both @pm and @oos" "prep.js: G1 is in both @pm and @oos; pick one" \
  $'@pm\nG1\n@oos\nG1'

# 7. The files.
check "facts.md" '### Batch 1

- [x] **F1** First fact.
- [ ] ~~**F2** Second fact.~~ replaced by F3
CORRECTION F2: it is the third fact
COMMENT F1 (seen): also true on Tuesdays

### Batch 2

- [ ] **F3** Third fact. (replaces F2) (out of scope)
- [ ] **F4** First question answered. (Q1)' "$(cat .prep/T1/facts.md)"
check "out-of-scope.md" '#T1 F3 Third fact. (replaces F2)' "$(cat .prep/T1/out-of-scope.md)"
check "commits" 'prep: #T1 F3 out of scope.
prep: #T1 Batch 2: F3–F4, G1 appended. Struck F2.
prep: #T1 Comments seen.
prep: #T1 Batch 1: F1–F2, Q1 appended.' "$(git log --format=%s)"

# 8. A capital [X] tick counts, a list-prefixed correction is flagged, and a
#    comment on a struck fact still prints once.
sub 's/^- \[ \] \*\*F4\*\*/- [X] **F4**/' .prep/T1/facts.md
printf -- '- CORRECTION F4: list-prefixed\nCOMMENT F2: on a struck fact\n' >> .prep/T1/facts.md
out=$(prep < /dev/null)
check "[X], unparsed, struck comment" 'Open: G1. Next: F5, Q2, G2, V1.
To record:
F2 COMMENT: on a struck fact
? unparsed: - CORRECTION F4: list-prefixed' "$out"
out=$(prep < /dev/null)
check "unparsed keeps printing" 'Open: G1. Next: F5, Q2, G2, V1.
To record:
? unparsed: - CORRECTION F4: list-prefixed' "$out"

# 9. A second ticket: CRLF input, no recommendation, @pm by number, chat replies.
prep2() { "${cmd[@]}" "$@" .prep/T2; }
out=$(printf '@facts\r\n- F1 One.\r\n- F2 Two.\r\n- F3 Three.\r\n@questions\r\nQ1 Who owns it?\r\n-> Product\r\nQ2 Which colour?\r\n-> none\r\n' | prep2)
check "CRLF input" "Batch 1: F1–F3, Q1–Q2 appended. Open: Q1–Q2. Unconfirmed: F1–F3. Next: F4, Q3, G1, V1." "$out"
check "no recommendation" '1' "$(grep -c '^➡️ No recommendation$' .prep/T2/questions.md)"
check "files stay LF" '0' "$(grep -c $'\r' .prep/T2/facts.md .prep/T2/questions.md | awk -F: '{s+=$2} END {print s}')"
refused2() { # refused2 <label> <expected error> <input> [flag]
  local out
  if out=$(prep2 ${4:-} 2>&1 <<< "$3"); then out="(accepted)"; fi
  check "$1" "$2" "$out"
}
refused2 "unknown section" "prep.js: unknown section @fact; use @facts, @questions, @grill, @verify, @drafts, @replies, @pm, @oos" \
  $'@fact\n- F4 Typo.'
refused2 "@pm with text" "prep.js: an @pm line is a question's number alone, like Q3; prep.js copies its title and recommendation, got: Q1 Who owns it? [Product]" \
  $'@pm\nQ1 Who owns it? [Product]'
out=$(prep2 <<< $'@pm\nQ1')
check "@pm by number" "Q1 waiting on PM. Open: Q2. Waiting on PM: Q1. Unconfirmed: F1–F3. Next: F4, Q3, G1, V1." "$out"
check "pm-questions.md" '#T2 Q1 Who owns it? [Product]' "$(cat .prep/pm-questions.md)"

# 10. A chat reply goes into the files, all or nothing.
before=$(cat .prep/T2/facts.md .prep/T2/questions.md)
refused2 "reply refuses a bad item" "prep.js: nothing written; fix these and send the reply again:
F9 is not in facts.md: F9 ok
start a fact line with ok, wrong, note or oos: F2 per-user

$("${cmd[@]}" --format)
Show the user this message and wait for their corrected reply." $'F1 ok\nF9 ok\nF2 per-user' --reply
check "refused reply writes nothing" "$before" "$(cat .prep/T2/facts.md .prep/T2/questions.md)"
out=$(prep2 --reply <<'EOF'
F1-F2 ok
F3 wrong: it is four
F1 note: also on Tuesdays
Q2 yes
thanks, looks good
EOF
)
check "reply" 'Reply: ticked F1–F2; corrections on F3; comments on F1; answers to Q2.
Open: Q2. Waiting on PM: Q1. Next: F4, Q3, G1, V1.
To record:
F3 CORRECTION: it is four
F1 COMMENT: also on Tuesdays
Q2 ANSWER: yes (there was no recommendation to accept)
Not items, for you to handle:
thanks, looks good' "$out"
check "reply in the files" '- [x] **F1** One.
- [x] **F2** Two.
- [ ] **F3** Three.
CORRECTION F3: it is four
COMMENT F1 (seen): also on Tuesdays' "$(grep -E '^(- |COMMENT|CORRECTION)' .prep/T2/facts.md)"
refused2 "reply refuses a filled answer" "prep.js: nothing written; fix these and send the reply again:
Q2 already has an answer in questions.md; change it there: Q2 blue

$("${cmd[@]}" --format)
Show the user this message and wait for their corrected reply." 'Q2 blue' --reply

# 11. Git: commits are marked, off by default, and .prep/no-commit stops them.
check "reply commit" 'prep: #T2 Reply: ticked F1–F2; corrections on F3; comments on F1; answers to Q2.' "$(git log -1 --format=%s)"
touch .prep/no-commit
n=$(git rev-list --count HEAD)
prep2 <<< $'@facts\n- F4 Four. (replaces F3)' > /dev/null
check "no-commit" "$n" "$(git rev-list --count HEAD)"
rm .prep/no-commit
(unset PREP_COMMIT; prep2 <<< $'@facts\n- F5 Five.' > /dev/null)
check "commits off by default: file written" '- [ ] **F5** Five.' "$(grep 'F5' .prep/T2/facts.md)"
check "commits off by default: no commit" "$n" "$(git rev-list --count HEAD)"

# 12. The lock: a live one makes the call wait, then give up; a stale one is taken over.
echo 1 > .prep/T2/.lock
if out=$(PREP_LOCK_WAIT_MS=200 prep2 2>&1 < /dev/null); then out="(accepted)"; fi
check "live lock" "prep.js: another write to $PWD/.prep/T2 is still running ($PWD/.prep/T2/.lock); try again" "$out"
touch -t 202001010000 .prep/T2/.lock
prep2 < /dev/null > /dev/null
check "stale lock taken over, then released" "no lock" "$([[ -e .prep/T2/.lock ]] && echo lock || echo 'no lock')"
check "no temp files left" "" "$(find .prep -name '*.tmp')"

# 13. Answers of pm and oos need no model: the script acts on them itself.
prep3() { "${cmd[@]}" "$@" .prep/T3; }
prep3 > /dev/null <<'EOF'
@facts
- F1 One.
- F2 Two.
@questions
Q1 Who decides?
-> Product
Q2 Bulk retry?
-> No
Q3 Colour?
-> none
EOF
sub 's/^ANSWER Q1:$/ANSWER Q1: pm question/' .prep/T3/questions.md
before=$(cat .prep/pm-questions.md .prep/T3/*.md)
out=$(prep3 --peek)
check "peek shows pm without writing it" 'Q1 waiting on PM.
Open: Q2–Q3. Waiting on PM: Q1. Unconfirmed: F1–F2. Next: F3, Q4, G1, V1.' "$out"
check "peek wrote nothing" "$before" "$(cat .prep/pm-questions.md .prep/T3/*.md)"
check "status matches peek" "$out" "$(prep3 < /dev/null)"
check "pm logged" '#T3 Q1 Who decides? [Product]' "$(grep '^#T3' .prep/pm-questions.md)"
out=$(prep3 --reply <<< $'Q2 oos\nF2 oos\nQ1 Product, through the admin page')
check "reply: oos and the PM's answer" 'Reply: corrections on F2; answers to Q2, Q1. Q2 out of scope. F2 out of scope.
Open: Q3. Waiting on PM: Q1. Unconfirmed: F1. Next: F3, Q4, G1, V1.
To record:
Q1 ANSWER: Product, through the admin page' "$out"
check "oos logged" '#T3 Q2 Bulk retry?
#T3 F2 Two.' "$(grep '^#T3' .prep/T3/out-of-scope.md)"

# 14. A batch call that also acts on an answer says both, one space apart.
sub 's/^ANSWER Q3:$/ANSWER Q3: pm/' .prep/T3/questions.md
check "note before a batch" 'Q3 waiting on PM. Batch 2: F3 appended. Open: none. Waiting on PM: Q1, Q3. Unconfirmed: F1, F3. Next: F4, Q4, G1, V1.' \
  "$(prep3 <<< $'@facts\n- F3 Three.' | head -1)"
check "note before a batchless summary" 'F1 out of scope. out-of-scope.md appended. Open: none. Waiting on PM: Q1, Q3. Unconfirmed: F3. Next: F4, Q4, G1, V1.' \
  "$(printf 'CORRECTION F1: oos\n' >> .prep/T3/facts.md; prep3 <<< $'@oos\nDark mode' | head -1)"

# 15. The extension finds the status line under a note. Runs this repo's
#     prep.js through extension/prep.js, with a stand-in for the vscode module.
"${cmd[@]}" .prep/T5 > /dev/null <<'EOF'
@facts
- F1 One.
@questions
Q1 Who decides?
-> Product
Q2 Which limit?
-> 5
EOF
sub 's/^ANSWER Q1:$/ANSWER Q1: pm question/' .prep/T5/questions.md
cat > "$tmp/panel.js" <<'EOF'
const Module = require('module');
const [, , repo, dir] = process.argv;
const settings = { nodePath: process.execPath, scriptPath: `${repo}/skills/fact-prep/prep.js` };
const vscode = { workspace: { getConfiguration: () => ({ get: (k) => settings[k] }) } };
const load = Module._load;
Module._load = (name, ...rest) => (name === 'vscode' ? vscode : load(name, ...rest));
require(`${repo}/extension/prep.js`).load(dir).then(({ peek }) => {
  if (!peek.ok) { console.log(peek.error); return; }
  console.log(`open ${peek.open} | pm ${peek.pm} | unconfirmed ${peek.unconfirmed}`);
  for (const l of peek.toRecord) console.log(l);
});
EOF
panel() { node "$tmp/panel.js" "$repo" "$1"; }
check "panel: status under a note" 'open Q2 | pm Q1 | unconfirmed F1' "$(panel .prep/T5)"

# 16. The PM's answers arrive through .prep/pm-inbox.md, which prep.js files.
prep4() { "${cmd[@]}" "$@" .prep/T4; }
prep4 > /dev/null <<'EOF'
@facts
- F1 One.
@questions
Q1 Who decides?
-> Product
Q2 Which limit?
-> 5
EOF
prep4 --reply > /dev/null <<< $'Q1 pm\nQ2 pm'
cat >> .prep/pm-inbox.md <<'EOF'
SENT T4/Q1 2026-12-16 teams
PM-ANSWER T4/Q1 (Dana (PM), teams, 2026-12-16): "Product, via the admin page"
PM-ANSWER T4/Q9 (Dana, teams, 2026-12-16): "No such question"
PM-ANSWER T4/Q2 Dana: five
PM-UNCLEAR T4/Q2 (Dana, teams, 2026-12-16): "Which limit?"
EOF
before=$(cat .prep/*.md .prep/T4/*.md)
expected='PM answer to Q1 filed. PM answer to Q9 not filed: Q9 is not in questions.md. PM answer not filed, wrong shape: PM-ANSWER T4/Q2 Dana: five.
Open: none. Waiting on PM: Q1–Q2. Unconfirmed: F1. Next: F2, Q3, G1, V1.
To record:
Q1 ANSWER: Product, via the admin page (PM: Dana (PM), teams, 2026-12-16)
PM reply unclear, for the user (ask the PM again, or answer it yourself):
Q2 Which limit? (PM: Dana, teams, 2026-12-16)'
check "inbox: peek shows it all" "$expected" "$(prep4 --peek)"
check "inbox: peek writes nothing" "$before" "$(cat .prep/*.md .prep/T4/*.md)"
check "inbox: status matches peek" "$expected" "$(prep4 < /dev/null)"
check "inbox: filed and seen lines marked, the rest left alone" 'SENT T4/Q1 2026-12-16 teams
PM-ANSWER T4/Q1 (Dana (PM), teams, 2026-12-16): "Product, via the admin page" (used)
PM-ANSWER T4/Q9 (Dana, teams, 2026-12-16): "No such question"
PM-ANSWER T4/Q2 Dana: five
PM-UNCLEAR T4/Q2 (Dana, teams, 2026-12-16): "Which limit?" (seen)' "$(cat .prep/pm-inbox.md)"
grep -vE 'Q9|Q2 Dana' .prep/pm-inbox.md > "$tmp/inbox" && cat "$tmp/inbox" > .prep/pm-inbox.md
out=$(prep4 <<< $'@facts\n- F2 Product decides, through the admin page. (Q1)')
check "inbox: used line not filed again" 'Batch 2: F2 appended. Open: none. Waiting on PM: Q2. Unconfirmed: F1–F2. Next: F3, Q3, G1, V1.' "$out"
check "pm-questions: answered marked" '#T4 Q1 Who decides? [Product] (answered)
#T4 Q2 Which limit? [5]' "$(grep '^#T4' .prep/pm-questions.md)"
echo 'PM-UNCLEAR T4/Q2 (Dana, teams, 2026-12-17): "Hm?"' >> .prep/pm-inbox.md
check "panel: an unclear reply with nothing to record" 'open  | pm Q2 | unconfirmed F1,F2
PM reply unclear, for the user (ask the PM again, or answer it yourself):
Q2 Hm? (PM: Dana, teams, 2026-12-17)' "$(panel .prep/T4)"
prep4 < /dev/null > /dev/null
check "inbox: commit says what was seen" 'prep: #T4 Unclear PM replies seen.' "$(git log -1 --format=%s)"

# 17. A reply goes to replies.md, not facts.md, and adds no batch and no fact.
prep6() { "${cmd[@]}" .prep/T6; }
prep6 > /dev/null <<< $'@facts\n- F1 One.'
out=$(prep6 <<< $'@replies\nF1 It means one.')
check "reply to a comment" 'Replied on F1. Open: none. Unconfirmed: F1. Next: F2, Q1, G1, V1.' "$out"
check "no reply in facts.md" '### Batch 1

- [ ] **F1** One.' "$(cat .prep/T6/facts.md)"
check "reply in replies.md" 'REPLY F1: It means one.' "$(cat .prep/T6/replies.md)"
check "reply committed" '.prep/T6/replies.md' "$(git show --name-only --format= HEAD)"
if out=$(prep6 2>&1 <<< $'@replies\nF9 No such fact.'); then out="(accepted)"; fi
check "refuses a reply to a missing fact" "prep.js: @replies names F9, which is not in facts.md" "$out"

# 17b. A question whose answer only asked something is asked again as a new
#      question; one that also decided something closes with its fact.
prep7() { "${cmd[@]}" "$@" .prep/T7; }
prep7 > /dev/null <<'EOF'
@facts
- F1 One.
@questions
Q1 Which limit?
-> 5
Q2 Who decides?
-> Product
Q3 Which day?
-> Monday
Q4 Which size?
-> Small
EOF
sub 's/^ANSWER Q1:$/ANSWER Q1: is 5 normal?/' .prep/T7/questions.md
awk '{print} /^ANSWER Q1:/ {print "and who set it?"}' .prep/T7/questions.md > "$tmp/q" && cat "$tmp/q" > .prep/T7/questions.md
sub 's/^ANSWER Q2:$/ANSWER Q2: Product. Who is that now?/' .prep/T7/questions.md
sub 's/^ANSWER Q4:$/ANSWER Q4: pm/' .prep/T7/questions.md
printf 'COMMENT F1: why?\n' >> .prep/T7/facts.md
prep7 < /dev/null > /dev/null
printf 'COMMENT F1: typed later\n' >> .prep/T7/facts.md
if out=$(prep7 2>&1 <<< $'@replies\nQ1 Yes.'); then out="(accepted)"; fi
check "refuses a reply that leaves an answered question open" 'prep.js: @replies answers Q1, but nothing in this call closes it. Add a fact ending in (Q1) for what the user decided, or ask it again as a new question with a title ending in (replaces Q1)' "$out"
again() { local out; if out=$(prep7 2>&1 <<< "@questions"$'\n'"$2"); then out="(accepted)"; fi; check "$1" "prep.js: $3" "$out"; }
again "refuses to ask a missing question again" $'Q5 Which? (replaces Q9)\n-> 5' 'Q5 replaces Q9, which is not in questions.md'
again "refuses to ask one question again twice" $'Q5 Which? (replaces Q1)\n-> 5\nQ6 What? (replaces Q1)\n-> 5' 'Q1 is replaced twice'
again "(replaces Qn) ends the title" $'Q5 Which (replaces Q1) limit?\n-> 5' "Q5: '(replaces Q4)' must end the title and name one question, got: ❓ **Q5** - **Which (replaces Q1) limit?**:"
out=$(prep7 <<'EOF'
@facts
- F2 Product decides. (Q2)
@questions
Q5 How many tries does one upload get? (replaces Q1)
-> 5
@replies
Q1 Yes, and Product set it.
Q2 Dana.
Q4 Nobody knows yet.
F1 Because.
F1 And so on.
EOF
)
check "replies to questions" 'Batch 2: F2, Q5 appended. Replied on Q1, Q2, Q4, F1. Q1 asked again as Q5. Open: Q3, Q5. Waiting on PM: Q4. Unconfirmed: F1–F2. Next: F3, Q6, G1, V1.' "$out"
check "replies.md" 'ASKED Q1: is 5 normal? and who set it?
REPLY Q1: Yes, and Product set it. Asked again as Q5.

ASKED Q2: Product. Who is that now?
REPLY Q2: Dana.

REPLY Q4: Nobody knows yet.

ASKED F1: why?
REPLY F1: Because.
REPLY F1: And so on.' "$(cat .prep/T7/replies.md)"
check "answers stay as they were" 'ANSWER Q1: is 5 normal?
and who set it?
ANSWER Q2: Product. Who is that now?
ANSWER Q3:
ANSWER Q4: pm
ANSWER Q5:' "$(grep -A1 '^ANSWER' .prep/T7/questions.md | grep -v '^-*$')"
check "the new question can be answered in chat" 'Q5 ANSWER: 5' "$(prep7 --reply <<< 'Q5 5' | grep '^Q5')"
if out=$(prep7 2>&1 <<< $'@questions\nQ6 Which? (replaces Q1)\n-> 5'); then out="(accepted)"; fi
check "refuses to ask a closed question again" 'prep.js: Q6 replaces Q1, which is already closed' "$out"
printf 'PM-ANSWER T7/Q4 (Dana, teams, 2026-12-16): "Large"\n' >> .prep/pm-inbox.md
prep7 < /dev/null > /dev/null
check "a reply never empties the PM's answer" 'Q4 ANSWER: Large (PM: Dana, teams, 2026-12-16)' "$(prep7 <<< $'@replies\nQ4 Fine.' | grep '^Q4')"
if out=$(prep7 2>&1 <<< $'@replies\nG1 No such question.'); then out="(accepted)"; fi
check "refuses a reply to a missing question" "prep.js: @replies names G1, which is not in grilling.md" "$out"
cat > "$tmp/replies.js" <<'EOF'
const Module = require('module');
const [, , repo, dir] = process.argv;
const settings = { nodePath: process.execPath, scriptPath: `${repo}/skills/fact-prep/prep.js` };
const vscode = { Uri: { file: (f) => f }, workspace: { textDocuments: [], getConfiguration: () => ({ get: (k) => settings[k] }) } };
const load = Module._load;
Module._load = (name, ...rest) => (name === 'vscode' ? vscode : load(name, ...rest));
const prep = require(`${repo}/extension/prep.js`);
const show = ({ facts, replies }) => {
  console.log('F1', facts.get('F1').notes.map((n) => `${n.kind}: ${n.text}`).join(' | '));
  for (const r of replies) console.log(r.read ? 'read' : 'new', r.id, `[${r.asked}]`, r.text.join(' / '));
};
prep.load(dir).then(async (t) => {
  show(t);
  prep.markRead(dir, t.replies.slice(0, 2).flatMap((r) => r.lines));
  show(await prep.load(dir));
});
EOF
check "panel: replies, and marking some as read" 'F1 COMMENT: why? | COMMENT: typed later
new Q1 [is 5 normal? and who set it?] Yes, and Product set it. Asked again as Q5.
new Q2 [Product. Who is that now?] Dana.
new Q4 [] Nobody knows yet.
new F1 [why?] Because. / And so on.
new Q4 [] Fine.
F1 COMMENT: why? | COMMENT: typed later
read Q1 [is 5 normal? and who set it?] Yes, and Product set it. Asked again as Q5.
read Q2 [Product. Who is that now?] Dana.
new Q4 [] Nobody knows yet.
new F1 [why?] Because. / And so on.
new Q4 [] Fine.' "$(node "$tmp/replies.js" "$repo" .prep/T7)"

# 18. Any folder is a topic, whatever it's called; topics side by side share
#     the PM files above them and keep their own out-of-scope.md.
mkdir -p "$tmp/plain/My topic" "$tmp/plain/other"
topic() { local t="$tmp/plain/$1"; shift; "${cmd[@]}" "$@" "$t"; }
out=$(topic 'My topic' <<'EOF'
@facts
- F1 One.
@questions
Q1 Who decides?
-> Product
@oos
Dark mode
EOF
)
check "topic outside .prep, with a space" "Batch 1: F1, Q1 appended. out-of-scope.md appended. Open: Q1. Unconfirmed: F1. Next: F2, Q2, G1, V1." "$out"
topic 'My topic' > /dev/null <<< $'@oos\nF1'
check "out-of-scope.md is in the topic" '#My topic Dark mode
#My topic F1 One.' "$(cat "$tmp/plain/My topic/out-of-scope.md")"
topic other > /dev/null <<< $'@questions\nQ1 Which limit?\n-> 5'
topic 'My topic' --reply > /dev/null <<< 'Q1 pm'
topic other > /dev/null <<< $'@pm\nQ1'
check "topics share pm-questions.md" '#My topic Q1 Who decides? [Product]
#other Q1 Which limit? [5]' "$(cat "$tmp/plain/pm-questions.md")"
echo 'PM-ANSWER My topic/Q1 (Dana, teams, 2026-12-16): "Product"' > "$tmp/plain/pm-inbox.md"
check "inbox is per topic" 'Open: none. Waiting on PM: Q1. Next: F1, Q2, G1, V1.' "$(topic other < /dev/null)"
check "inbox: a topic with a space" 'PM answer to Q1 filed.' "$(topic 'My topic' < /dev/null | head -1)"
check "a topic is found from inside it" 'Open: none. Waiting on PM: Q1. Next: F1, Q2, G1, V1.' "$(cd "$tmp/plain/other" && "${cmd[@]}" --peek .)"
if out=$("${cmd[@]}" "$tmp/no/such/topic" 2>&1 <<< $'@facts\n- F1 One.'); then out="(accepted)"; fi
check "refuses a mistyped path" "prep.js: folder $tmp/no/such does not exist" "${out//$PWD/$tmp}"
if out=$(topic typo 2>&1 <<< $'@facts\n- F2 Two.'); then out="(accepted)"; fi
check "a refused first call leaves no folder" 'no folder' "$([[ -e $tmp/plain/typo ]] && echo folder || echo 'no folder')"

# 19. The PM files have their own lock, taken only to change them.
echo 1 > "$tmp/plain/.lock"
check "a busy PM lock doesn't stop a topic" 'Batch 2: F1 appended. Open: none. Waiting on PM: Q1. Unconfirmed: F1. Next: F2, Q2, G1, V1.' \
  "$(PREP_LOCK_WAIT_MS=200 topic other <<< $'@facts\n- F1 One.')"
before=$(cat "$tmp/plain/other/"*.md)
if out=$(PREP_LOCK_WAIT_MS=200 topic other 2>&1 <<< $'@facts\n- F2 Five. (Q1)'); then out="(accepted)"; fi
check "a busy PM lock stops a PM write" 'still running' "$(grep -o 'still running' <<< "$out")"
check "and then nothing is written" "$before" "$(cat "$tmp/plain/other/"*.md)"
rm "$tmp/plain/.lock"

# 20. V questions work like Q and G, and each names its gap cause.
v() { topic other "$@"; }
vrefused() { local out; if out=$(v 2>&1 <<< "$2"); then out="(accepted)"; fi; check "$1" "prep.js: $3" "$out"; }
causes='branch never opened, wrong fact, shallow read, code changed since'
vrefused "refuses V without a gap cause" $'@verify\nV1 Stale?\n-> Yes' "V1 has no 'Gap cause: <cause>' line before its '->' line; use one of: $causes"
vrefused "refuses an unknown gap cause" $'@verify\nV1 Stale?\nGap cause: bad luck\n-> Yes' "V1 has an unknown gap cause 'bad luck'; use one of: $causes"
vrefused "refuses a gap cause after the recommendation" $'@verify\nV1 Stale?\n-> Yes\nGap cause: wrong fact' "V1: put the 'Gap cause:' line before the '->' line"
vrefused "refuses questions next to a clean pass" $'@verify\nV1 Stale?\nGap cause: wrong fact\n-> Yes\nNo problems found.' "@verify holds V questions or 'No problems found.', not both"
vrefused "refuses Q in @verify" $'@verify\nQ2 Stale?\n-> Yes' "@verify takes V questions, got: Q2 Stale?"
v > "$tmp/v.out" <<'EOF'
@verify
V1 Is the limit still five?
F1 says one, the code says five.
A) Five
B) One
Gap cause: Code changed since
-> A, because the code is newer.
V2 Who owns it?
Gap cause: branch never opened
-> none
V3 Bulk retry?
Gap cause: shallow read
-> No
V4 Which team?
Gap cause: wrong fact
-> Core
EOF
check "V questions" 'Batch 3: V1–V4 appended. Open: V1–V4. Waiting on PM: Q1. Unconfirmed: F1. Next: F2, Q2, G1, V5.' "$(cat "$tmp/v.out")"
check "verify.md" '### Batch 3

❓ **V1** - **Is the limit still five?**: F1 says one, the code says five.

- **A)** Five
- **B)** One

Gap cause: code changed since

➡️ A, because the code is newer.

ANSWER V1:' "$(head -12 "$tmp/plain/other/verify.md")"
cat > "$tmp/options.js" <<'EOF'
const Module = require('module');
const [, , repo, file] = process.argv;
const load = Module._load;
Module._load = (name, ...rest) => (name === 'vscode' ? {} : load(name, ...rest));
const prep = require(`${repo}/extension/prep.js`);
for (const q of prep.parseQuestions(require('fs').readFileSync(file, 'utf8').split('\n'), file).values()) {
  console.log(`${q.id} | ${q.cause} | ${prep.optionsOf(q).map((o) => o.letter + o.text + (o.recommended ? '*' : ''))} | ${q.body.join(' ')}`);
}
EOF
check "panel: V questions show their gap cause" 'V1 | code changed since | AFive*,BOne | F1 says one, the code says five.  - **A)** Five - **B)** One
V2 | branch never opened |  | ' "$(node "$tmp/options.js" "$repo" "$tmp/plain/other/verify.md" | head -2)"
out=$(v --reply <<< $'V1 yes\nV2 yes\nV3 oos\nV4 pm')
check "V replies" 'Reply: answers to V1, V2, V3, V4. V3 out of scope. V4 waiting on PM.
Open: V1–V2. Waiting on PM: Q1, V4. Unconfirmed: F1. Next: F2, Q2, G1, V5.
To record:
V1 ANSWER: yes
V2 ANSWER: yes (there was no recommendation to accept)' "$out"
check "V in the shared files" '#other V4 Which team? [Core]
#other V3 Bulk retry?' "$(cat "$tmp/plain/pm-questions.md" "$tmp/plain/other/out-of-scope.md" | grep ' V')"
check "panel: V questions" 'open V1,V2 | pm Q1,V4 | unconfirmed F1' "$(panel "$tmp/plain/other" | head -1)"
check "a V citation closes it" 'Batch 4: F2 appended. Struck F1. Open: V2. Waiting on PM: Q1, V4. Unconfirmed: F2. Next: F3, Q2, G1, V5.' \
  "$(v <<< $'@facts\n- F2 The limit is five. (V1) (replaces F1)' | head -1)"

# A verify with nothing to ask leaves a verify.md, so the command knows it ran.
c() { "${cmd[@]}" "$@" "$tmp/plain/clean" 2>&1; }
c > /dev/null <<< $'@facts\n- F1 One.'
check "a clean verify" 'No problems found, noted in verify.md. Open: none. Unconfirmed: F1. Next: F2, Q1, G1, V1.' "$(c <<< $'@verify\nNo problems found.')"
check "a clean verify.md" '### Batch 2

No problems found.' "$(cat "$tmp/plain/clean/verify.md")"
check "a clean verify leaves nothing open" 'Open: none. Unconfirmed: F1. Next: F2, Q1, G1, V1.' "$(c < /dev/null)"
check "panel: a clean verify has no questions" 'open  | pm  | unconfirmed F1' "$(panel "$tmp/plain/clean" | head -1)"
check "a later verify can still ask" 'Batch 3: V1 appended. Open: V1. Unconfirmed: F1. Next: F2, Q1, G1, V2.' \
  "$(c <<< $'@verify\nV1 Stale?\nGap cause: code changed since\n-> Yes')"

# A correction that only asks something: the reply hands the fact back, unticked.
k() { "${cmd[@]}" "$@" "$tmp/plain/asks" 2>&1; }
k > /dev/null <<< $'@facts\n- F1 One.\n- F2 Two.\n- F3 Three.'
k --reply > /dev/null <<< $'F1-F3 ok\nF1 wrong: is it not two?\nF2 wrong: it is five, why two?'
printf 'COMMENT F3 (seen): why?\nCORRECTION F3: it is four\n' >> "$tmp/plain/asks/facts.md"
check "a reply to a correction" 'Batch 2: F4 appended. Struck F2. Replied on F1, F2, F3. F1 back to confirm. Open: none. Unconfirmed: F1, F4. Next: F5, Q1, G1, V1.
To record:
F3 CORRECTION: it is four' "$(k <<< $'@facts\n- F4 Five. (replaces F2)\n@replies\nF1 No, one.\nF2 A typo.\nF3 Because.')"
check "only the correction that asked becomes a comment" '- [ ] **F1** One.
COMMENT F1 (seen): is it not two?
COMMENT F3 (seen): why?
CORRECTION F2: it is five, why two?
CORRECTION F3: it is four' "$(grep -E '\*\*F1|^C' "$tmp/plain/asks/facts.md" | sort)"
check "what the corrections asked is in replies.md" 'ASKED F1: is it not two?
ASKED F2: it is five, why two?
ASKED F3: why?' "$(grep '^ASKED' "$tmp/plain/asks/replies.md")"

# A question put off becomes a fact that says so, which grilling's decision replaces.
l() { "${cmd[@]}" "$@" "$tmp/plain/later" 2>&1; }
l > /dev/null <<< $'@questions\nQ1 What does picking a row do?\n-> It opens the card.'
l --reply > /dev/null <<< 'Q1 defer'
check "a deferred question closes" 'Batch 2: F1 appended. Open: none. Unconfirmed: F1. Next: F2, Q2, G1, V1.' \
  "$(l <<< $'@facts\n- F1 What picking a row does is not decided yet. (Q1)')"
l > /dev/null <<< $'@grill\nG1 What does picking a row do?\n-> It opens the card.'
check "grilling's decision replaces it" 'Batch 4: F2 appended. Struck F1. Open: none. Unconfirmed: F2. Next: F3, Q2, G2, V1.' \
  "$(l <<< $'@facts\n- F2 Picking a row opens its card. (G1) (replaces F1)')"

# Draft facts: accepting every recommendation records them without a model.
d() { "${cmd[@]}" "$@" "$tmp/plain/draft" 2>&1 || true; }
start() { # a topic with two drafted questions
  rm -rf "$tmp/plain/draft"
  d > /dev/null <<'EOF'
@facts
- F1 Lost work is fine.
@grill
G1 What happens to queued retries?
A) Drop them: simple, but work is **lost**
B) Drain them first: safe, but deploys wait
-> B, because lost work breaks the main flow.
G2 Who can change the cap?
-> Product
EOF
  d <<< $'@drafts\nG1 Retries are drained first. (G1) (replaces F1)\nG2 Product sets the cap.\nG2 The cap is shown to users.'
}
say_() { sub "s/^ANSWER $1:.*/ANSWER $1: $2/" "$tmp/plain/draft/grilling.md"; }
check "drafts saved" 'Drafts saved. Open: G1–G2. Unconfirmed: F1. Next: F2, Q1, G3, V1.' "$(start)"
check "drafts sit above the recommendation" 'Draft fact: Retries are drained first. (replaces F1)

➡️ B, because lost work breaks the main flow.' "$(grep -A2 '^Draft fact: Retries' "$tmp/plain/draft/grilling.md")"
check "panel: drafts are not part of the question" 'G2 |  |  | ' "$(node "$tmp/options.js" "$repo" "$tmp/plain/draft/grilling.md" | tail -1)"
say_ G1 'B) Drain them first: safe, but deploys wait'
check "one accepted: held" 'Open: G1–G2. Unconfirmed: F1. Next: F2, Q1, G3, V1.
Accepted so far: G1. Recorded without a model once you accept G2 too.' "$(d < /dev/null)"
say_ G2 Product
before=$(cat "$tmp/plain/draft"/*.md)
want='Every recommendation accepted: G1, G2 recorded as F2–F4. Struck F1.
Open: none. Next: F5, Q1, G3, V1.'
check "all accepted: peek" "$want" "$(d --peek)"
check "peek writes nothing" "$before" "$(cat "$tmp/plain/draft"/*.md)"
check "all accepted" "$want" "$(d < /dev/null)"
check "drafts are ticked facts" '- [ ] ~~**F1** Lost work is fine.~~ replaced by F2
- [x] **F2** Retries are drained first. (G1) (replaces F1)
- [x] **F3** Product sets the cap. (G2)
- [x] **F4** The cap is shown to users. (G2)' "$(grep '^- ' "$tmp/plain/draft/facts.md")"
check "no drafts left" 0 "$(grep -c '^Draft fact' "$tmp/plain/draft/grilling.md" || true)"
for a in B b\) yes 'B, because lost work breaks the main flow.'; do
  start > /dev/null; say_ G1 "$a"; say_ G2 yes
  if [[ $a == 'b)' ]]; then w='To record:'; else w='Open: none'; fi
  check "accepting with: $a" "$w" "$(d < /dev/null | grep -oE 'To record:|Open: none')"
done
for a in 'B, but only on Fridays' 'A) Drop them: simple, but work is lost' 'A' 'B) Drain them first, except on Fridays'; do
  start > /dev/null; say_ G1 "$a"; say_ G2 yes
  check "not accepting: $a" "To record:
G1 ANSWER: $a
G2 ANSWER: yes" "$(d < /dev/null | tail -3)"
  check "drops the drafts: $a" 0 "$(grep -c '^Draft fact' "$tmp/plain/draft/grilling.md" || true)"
done
start > /dev/null; say_ G1 yes; say_ G2 yes; echo 'COMMENT F1: why?' >> "$tmp/plain/draft/facts.md"
check "a comment goes to the model, with the answers" 'To record:
F1 COMMENT: why?
G1 ANSWER: yes
G2 ANSWER: yes' "$(d < /dev/null | tail -4)"
start > /dev/null; say_ G1 oos; d < /dev/null > /dev/null; say_ G2 yes
check "ruling one out drops the drafts" 'G2 ANSWER: yes' "$(d < /dev/null | tail -1)"
start > /dev/null
check "accepted in chat" 'Reply: answers to G1, G2. Every recommendation accepted: G1, G2 recorded as F2–F4. Struck F1.' "$(d --reply <<< $'G1 yes\nG2 yes' | head -1)"
start > /dev/null
check "more in the chat reply: the model handles it" 'G2 ANSWER: yes' "$(d --reply <<< $'G1 yes\nG2 yes\nand rename the flag' | grep '^G2')"
start > /dev/null; d --drop-drafts > /dev/null
check "--drop-drafts" 0 "$(grep -c '^Draft fact' "$tmp/plain/draft/grilling.md" || true)"
check "drafts must cover every question" 'prep.js: @drafts must cover every open question; add G2, or leave out @drafts' "$(d <<< $'@drafts\nG1 One.')"
check "no draft without a recommendation" 'prep.js: G3 has no recommendation to accept, so its answer needs you; leave out @drafts' "$(d <<< $'@grill\nG3 Which?\n-> none\n@drafts\nG1 One.\nG2 Two.')"
check "a refused draft writes nothing" 0 "$(grep -c 'G3' "$tmp/plain/draft/grilling.md" || true)"
check "drafts are for Q and G" "prep.js: an @drafts line is 'G3 <fact>', for a Q or G question, got: V1 x" "$(d <<< $'@drafts\nV1 x')"
check "no offer to draft for fact-prep" '' "$(rm -rf "$tmp/plain/draft"; d <<< $'@questions\nQ1 Which?\n-> Five' | grep '@drafts' || true)"
start > /dev/null
check "no offer to draft when a question has no recommendation" '' "$(d <<< $'@grill\nG3 Which?\n-> none' | grep '@drafts' || true)"
start > /dev/null; d <<< $'@facts\n- F2 New.' > /dev/null
check "a later write drops the drafts" 0 "$(grep -c '^Draft fact' "$tmp/plain/draft/grilling.md" || true)"

# A cited file and its lines must exist; other kinds of source are left alone.
c() { (cd "$tmp/plain" && "${real[@]}" cite 2>&1 <<< "@facts
- F$1" || true) | head -1; }
printf 'one\ntwo\nthree\n' > "$tmp/plain/code.ts"
check "a cited file must exist" "prep.js: F1 cites gone.ts, which is not a file; give its path from $(cd "$tmp/plain" && pwd -P)" "$(c '1 A. (src: gone.ts:1)')"
check "cited lines must exist" 'prep.js: F1 cites code.ts:2-4, but the file has 3 lines; cite the lines that show the fact' "$(c '1 A. (src: code.ts:2-4)')"
check "a bad citation writes nothing" no "$([[ -e $tmp/plain/cite/facts.md ]] && echo yes || echo no)"
n=0
for src in 'code.ts:3' "$(cd "$tmp/plain" && pwd -P)/code.ts:1-3, code.ts:2, 3" 'grep retry, backoff in src/' 'https://example.com:443/x' 'Dana, 10:30' 'notes.txt'; do
  n=$((n + 1))
  check "a good source: $src" "Batch $n: F$n appended." "$(c "$n Fact $n. (src: $src)" | grep -oE '^Batch [0-9]+: F[0-9]+ appended\.' || true)"
done

# The rules for recording: only for what came up, and never for --peek.
rules() { "${real[@]}" "$@" "$tmp/plain/draft" | sed -n '/^How to record:$/,$p' | grep -oE '^(How to record:|- [^:]*:)'; }
start > /dev/null
check "nothing to record, no rules" '' "$(rules < /dev/null || true)"
echo 'CORRECTION F1: no' >> "$tmp/plain/draft/facts.md"; say_ G1 'something else'
check "peek prints no rules" '' "$(rules --peek || true)"
check "rules for a correction and an answer" 'How to record:
- ANSWER:
- CORRECTION:' "$(rules < /dev/null)"
echo 'COMMENT F1: why?' >> "$tmp/plain/draft/facts.md"
check "rules for a chat reply with more in it" 'How to record:
- ANSWER:
- CORRECTION:
- COMMENT:
- Not items:' "$(rules --reply <<< 'and rename the flag')"
# A comment typed mid-round waits for a call without sections.
start > /dev/null; echo 'COMMENT F1: typed mid-round' >> "$tmp/plain/draft/facts.md"
check "a call with sections doesn't list a new comment" 0 "$(d <<< $'@facts\n- F2 New.' | grep -c 'COMMENT' || true)"
check "or mark it seen" 'COMMENT F1: typed mid-round' "$(grep COMMENT "$tmp/plain/draft/facts.md")"
d <<< $'@drafts\nG1 One.\nG2 Two.' > /dev/null
check "but it still drops the drafts" 0 "$(grep -c '^Draft fact' "$tmp/plain/draft/grilling.md" || true)"
check "peek lists it" 'F1 COMMENT: typed mid-round' "$(d --peek | grep COMMENT)"
check "the next call without input lists it" 'F1 COMMENT: typed mid-round' "$(d < /dev/null | grep '^F1 COMMENT')"
check "and marks it seen" 'COMMENT F1 (seen): typed mid-round' "$(grep COMMENT "$tmp/plain/draft/facts.md")"
rm -rf "$tmp/plain/draft"
check "a fact without its dash" '- [ ] **F1** One.' "$(d <<< $'@facts\nF1 One.' > /dev/null; grep F1 "$tmp/plain/draft/facts.md")"

if [[ $fail -eq 0 ]]; then echo "all passed"; else exit 1; fi
