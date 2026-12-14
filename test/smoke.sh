#!/usr/bin/env bash
# Smoke test for prep.sh: runs one ticket through a throwaway git repo and
# checks every line the script prints. Needs bash 4.3+ and GNU sed (Git Bash).
#
#   bash test/smoke.sh
set -euo pipefail

prep="$(cd "$(dirname "$0")/.." && pwd)/skills/fact-prep/prep.sh"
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
prep() { "$BASH" "$prep" .prep/T1; }

# 1. First batch.
out=$(prep <<'EOF'
@facts
- First fact.
- Second fact.
@questions
Q First question?
-> Yes
EOF
)
check "batch 1" "Batch 1: F1–F2, Q1 appended. Open: Q1. Unconfirmed: F1–F2." "$out"

# 2. The user ticks F1, answers Q1, corrects F2, comments on F1.
sed -i 's/^- \[ \] \*\*F1\*\*/- [x] **F1**/' .prep/T1/facts.md
sed -i 's/^ANSWER Q1:$/ANSWER Q1: yes, first/' .prep/T1/questions.md
printf 'CORRECTION F2: it is the third fact\nCOMMENT F1: also true on Tuesdays\n' >> .prep/T1/facts.md
expected='Open: Q1.
To record:
F2 "Second fact." CORRECTION: it is the third fact
F1 "First fact." COMMENT: also true on Tuesdays
Q1 "First question?" ANSWER: yes, first'
before=$(cat .prep/T1/facts.md)
out=$("$BASH" "$prep" --peek .prep/T1 <<< $'@facts\n- Ignored by peek.')
check "peek shows the comment" "$expected" "$out"
check "peek ignores stdin and changes nothing" "$before" "$(cat .prep/T1/facts.md)"
check "peek on a ticket with no files prints nothing" "" "$("$BASH" "$prep" --peek .prep/T9)"
out=$(prep < /dev/null)
check "status shows answer, correction, comment" "$expected" "$out"

# 3. The comment prints once.
out=$(prep < /dev/null)
check "comment prints once" 'Open: Q1.
To record:
F2 "Second fact." CORRECTION: it is the third fact
Q1 "First question?" ANSWER: yes, first' "$out"

# 4. The model records it all.
out=$(prep <<'EOF'
@facts
- Third fact. (replaces F2)
- First question answered. (Q1)
@grill
G First grilling question?
-> No
EOF
)
check "batch 2" "Batch 2: F3–F4, G1 appended. Struck F2. Open: G1. Unconfirmed: F3–F4." "$out"

# 5. A fact ruled out of scope leaves Unconfirmed.
out=$(prep <<'EOF'
@oos
F3
EOF
)
check "out of scope" "F3 out of scope. Open: G1. Unconfirmed: F4." "$out"

# 6. The script refuses a boxed fact and writes nothing.
if out=$(prep 2>&1 <<'EOF'
@facts
- [ ] Boxed fact.
EOF
); then out="(accepted)"; fi
check "refuses a box" "prep.sh: leave out the checkbox; prep.sh adds it: - [ ] Boxed fact." "$out"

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
check "[X], unparsed, struck comment" 'Open: G1.
To record:
F2 "Second fact. (struck, replaced by F3)" COMMENT: on a struck fact
? unparsed: - CORRECTION F4: list-prefixed' "$out"
out=$(prep < /dev/null)
check "unparsed keeps printing" 'Open: G1.
To record:
? unparsed: - CORRECTION F4: list-prefixed' "$out"

if [[ $fail -eq 0 ]]; then echo "all passed"; else exit 1; fi
