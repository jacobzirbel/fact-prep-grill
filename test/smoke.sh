#!/usr/bin/env bash
# Smoke test for prep.js: runs one ticket through a throwaway git repo and
# checks every line the script prints. The test needs bash and GNU sed (Git
# Bash works); prep.js itself needs only Node 18+.
#
#   bash test/smoke.sh                                   # runs prep.js
#   bash test/smoke.sh node path/to/prep.js              # runs any command
set -euo pipefail

repo="$(cd "$(dirname "$0")/.." && pwd)"
if [[ $# -eq 0 ]]; then set -- node "$repo/skills/fact-prep/prep.js"; fi
cmd=()
for a in "$@"; do # paths are taken from where you ran this; the test runs elsewhere
  if [[ -e $a ]]; then a="$(cd "$(dirname "$a")" && pwd)/$(basename "$a")"; fi
  cmd+=("$a")
done
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
cd "$tmp"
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
prep() { "${cmd[@]}" .prep/T1; }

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
check "batch 1" "Batch 1: F1–F2, Q1 appended. Open: Q1. Unconfirmed: F1–F2. Next: F3, Q2, G1." "$out"

# 2. The user ticks F1, answers Q1, corrects F2, comments on F1.
sed -i 's/^- \[ \] \*\*F1\*\*/- [x] **F1**/' .prep/T1/facts.md
sed -i 's/^ANSWER Q1:$/ANSWER Q1: yes, first/' .prep/T1/questions.md
printf 'CORRECTION F2: it is the third fact\nCOMMENT F1: also true on Tuesdays\n' >> .prep/T1/facts.md
before=$(cat .prep/T1/facts.md)
out=$("${cmd[@]}" --peek .prep/T1 <<< $'@facts\n- F3 Ignored by peek.')
expected='Open: Q1. Next: F3, Q2, G1.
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
check "comment prints once" 'Open: Q1. Next: F3, Q2, G1.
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
check "batch 2" "Batch 2: F3–F4, G1 appended. Struck F2. Open: G1. Unconfirmed: F3–F4. Next: F5, Q2, G2." "$out"

# 5. A fact ruled out of scope leaves Unconfirmed.
out=$(prep <<'EOF'
@oos
F3
EOF
)
check "out of scope" "F3 out of scope. Open: G1. Unconfirmed: F4. Next: F5, Q2, G2." "$out"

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

# 7. The files.
check "facts.md" '### Batch 1

- [x] **F1** First fact.
- [ ] ~~**F2** Second fact.~~ replaced by F3
CORRECTION F2: it is the third fact
COMMENT F1 (seen): also true on Tuesdays

### Batch 2

- [ ] **F3** Third fact. (replaces F2) (out of scope)
- [ ] **F4** First question answered. (Q1)' "$(cat .prep/T1/facts.md)"
check "out-of-scope.md" '#T1 F3 Third fact. (replaces F2)' "$(cat .prep/out-of-scope.md)"
check "commits" '#T1 F3 out of scope.
#T1 Batch 2: F3–F4, G1 appended. Struck F2.
#T1 Comments seen.
#T1 Batch 1: F1–F2, Q1 appended.' "$(git log --format=%s)"

# 8. A capital [X] tick counts, a list-prefixed correction is flagged, and a
#    comment on a struck fact still prints once.
sed -i 's/^- \[ \] \*\*F4\*\*/- [X] **F4**/' .prep/T1/facts.md
printf -- '- CORRECTION F4: list-prefixed\nCOMMENT F2: on a struck fact\n' >> .prep/T1/facts.md
out=$(prep < /dev/null)
check "[X], unparsed, struck comment" 'Open: G1. Next: F5, Q2, G2.
To record:
F2 COMMENT: on a struck fact
? unparsed: - CORRECTION F4: list-prefixed' "$out"
out=$(prep < /dev/null)
check "unparsed keeps printing" 'Open: G1. Next: F5, Q2, G2.
To record:
? unparsed: - CORRECTION F4: list-prefixed' "$out"

if [[ $fail -eq 0 ]]; then echo "all passed"; else exit 1; fi
