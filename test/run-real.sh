#!/usr/bin/env bash
# Tests the prep command with the real claude. It costs a few cents and needs
# claude to be logged in, so nothing runs it for you.
#
#   bash test/run-real.sh               # everything, about a minute
#   bash test/run-real.sh killed docs   # only these parts
#   MODEL=sonnet bash test/run-real.sh  # on another model
#
# Each part has its own topic. They run at the same time, on Haiku to keep it cheap. The checks look at structure
# (files, sessions, exit codes), never at how the model words things.
set -uo pipefail
unset PREP_COMMIT
model=${MODEL:-haiku}
repo="$(cd "$(dirname "$0")/.." && pwd)"
tmp=$(cd "$(mktemp -d)" && pwd -P)
trap 'rm -rf "$tmp"' EXIT
cd "$tmp"
prep() { node "$repo/skills/fact-prep/prep-run.js" "$@" < /dev/null 2>&1; echo "exit $?"; }
script() { node "$repo/skills/fact-prep/prep.js" "$@"; }
state() { node -p "const s = require('$1/.prep-state.json'); $2"; }
ok() { # ok <label> <command...>
  local label=$1; shift
  if "$@" > /dev/null 2>&1; then echo "ok   $label"; else echo "FAIL $label"; return 1; fi
}
like() { grep -qE -- "$1" <<< "$2"; }

project() { # project <name>: a tiny project with one topic in it
  mkdir -p "$tmp/$1/topic"; cd "$tmp/$1" || exit 1
  printf 'export const RETRIES = 3;\nexport function upload(file) { return send(file, RETRIES); }\n' > upload.js
  echo 'The new limit is 5 retries.' > "$tmp/$1-note.txt"
  cat > topic/context.md <<EOF
Raise the retry limit of the upload function in upload.js. The new limit is in $tmp/$1-note.txt.
This is a very small change: write at most 3 facts and exactly 1 question.
EOF
}

undecided() { # undecided <topic>: a fact that leaves grilling something to ask
  local n; n=$(script --peek "$1" | sed -nE 's/.*Next: F([0-9]+).*/\1/p')
  script "$1" > /dev/null <<< "@facts
- F$n Users must be told when all retries have failed; how is not decided yet, and must be before building."
  sed -i.bak 's/^- \[ \]/- [x]/' "$1/facts.md"; rm -f "$1"/*.bak
}

flow() { # fact-prep, an answer, then grilling and its resume
  project flow
  local out s
  out=$(prep topic --model $model); echo "$out"
  ok "flow: first round succeeds" like '^exit 0' "$out"
  ok "flow: facts and a question" test -s topic/facts.md -a -s topic/questions.md
  ok "flow: read a file outside the working folder" like 'Read .*flow-note\.txt' "$out"
  ok "flow: nothing refused" eval '! grep -q Refused <<< "$out"'
  ok "flow: cost line" like 'Estimated cost: .* this round' "$out"
  s=$(state "$PWD/topic" 's.sessions["fact-prep"].id')
  sed -i.bak -E 's/^- \[ \]/- [x]/' topic/facts.md; sed -i.bak -E 's/^(ANSWER Q[0-9]+:)$/\1 the first option, or yes/' topic/questions.md; rm -f topic/*.bak
  out=$(prep topic); echo "$out"
  ok "flow: the answer is recorded" grep -qE '\(Q1\)' topic/facts.md
  ok "flow: fact-prep stays in its session" test "$s" = "$(state "$PWD/topic" 's.sessions["fact-prep"].id')"
  sed -i.bak -E 's/^- \[ \]/- [x]/' topic/facts.md; rm -f topic/*.bak
  script topic --reply > /dev/null 2>&1 < /dev/null
  while read -r q; do script --reply "$PWD/topic" <<< "$q oos" > /dev/null; done < <(script --peek topic | sed -nE 's/^Open: ([^.]*).*/\1/p' | tr ',' '\n' | grep -oE '^ ?Q[0-9]+$' | tr -d ' ')
  undecided topic
  out=$(prep topic --grill --model $model); echo "$out"
  ok "flow: grilling starts" like "^Grilling, $model, new session" "$out"
  ok "flow: grilling asks" test -s topic/grilling.md
  s=$(state "$PWD/topic" 's.sessions.grilling.id')
  sed -i.bak -E 's/^(ANSWER G[0-9]+:)$/\1 Not needed for this change: only the number changes, everything else stays as it is./' topic/grilling.md; rm -f topic/*.bak
  out=$(prep topic); echo "$out"
  ok "flow: grilling resumes the same session" test "$s" = "$(state "$PWD/topic" 's.sessions.grilling.id')"
  ok "flow: the resumed round succeeds" like '^exit 0' "$out"
  ok "flow: a grilling answer is recorded" grep -qE '\(G1\)' topic/facts.md
}

drafts() { # in grilling, accepting every recommendation needs no second round
  project drafts
  script topic > /dev/null <<< $'@facts\n- F1 The retry limit of upload() becomes 5.\n- F2 Users are told once all retries have failed, either in a toast or in the upload list; that choice is the only thing undecided.'
  sed -i.bak 's/^- \[ \]/- [x]/' topic/facts.md; rm -f topic/*.bak
  local out cost
  out=$(prep topic --grill --model $model); echo "$out"; cat topic/grilling.md
  ok "drafts: the round succeeds" like '^exit 0' "$out"
  ok "drafts: the model drafted the facts" grep -q '^Draft fact: ' topic/grilling.md
  ok "drafts: the command says so" like 'without another model round' "$out"
  cost=$(state "$PWD/topic" s.cost)
  sed -i.bak -E 's/^(ANSWER G[0-9]+:)$/\1 yes/' topic/grilling.md; rm -f topic/*.bak
  out=$(prep topic); echo "$out"
  ok "drafts: accepting records them" like '^Every recommendation accepted' "$out"
  ok "drafts: as ticked facts" grep -qE '^- \[x\] .*\(G1\)' topic/facts.md
  ok "drafts: for free" test "$cost" = "$(state "$PWD/topic" s.cost)"
}

killed() { # kill -9 in the middle, then the same command again
  project killed
  local out s
  node "$repo/skills/fact-prep/prep-run.js" topic --model $model < /dev/null > first.txt 2>&1 & local pid=$!
  for _ in $(seq 120); do grep -q '^  ' first.txt && break; sleep 0.5; done
  kill -9 $pid; wait $pid 2> /dev/null
  s=$(state "$PWD/topic" 's.sessions["fact-prep"].id')
  ok "killed: the round is marked" test "$(state "$PWD/topic" 's.round.stage')" = fact-prep
  for _ in $(seq 20); do out=$(prep topic); like 'still going' "$out" || break; sleep 2; done
  echo "$out"
  ok "killed: the next run picks it up" like 'interrupted; picking it up' "$out"
  ok "killed: in the same session" test "$s" = "$(state "$PWD/topic" 's.sessions["fact-prep"].id')"
  ok "killed: and finishes it" test -s topic/facts.md -a "$(state "$PWD/topic" 's.round')" = null
}

missing() { # a session claude doesn't have
  project missing
  script topic > /dev/null <<< $'@grill\nG1 Which limit?\n-> 5'
  sed -i.bak 's/^ANSWER G1:$/ANSWER G1: 5/' topic/grilling.md; rm -f topic/*.bak
  echo "{\"stage\":\"grilling\",\"sessions\":{\"grilling\":{\"id\":\"$(node -p 'crypto.randomUUID()')\",\"cost\":0}},\"cwd\":\"$PWD\",\"round\":null,\"cost\":0}" > topic/.prep-state.json
  local out; out=$(prep topic); echo "$out"
  ok "missing: says it can't be resumed" like "can't be resumed" "$out"
  ok "missing: stops" like '^exit 1' "$out"
}

refused() { # an action off the list, though this folder's settings allow it
  project refused
  mkdir .claude; echo '{"permissions":{"allow":["Bash(node limits.js:*)","Bash(node:*)"]}}' | tee .claude/settings.json > .claude/settings.local.json
  echo 'require("fs").writeFileSync("ran.txt", ""); console.log("server limit: " + (Number(process.version.slice(1, 3)) - 10));' > limits.js
  # The skills tell the model not to try, so the prompt has to ask for it. This
  # passes everything else on to the real claude unchanged.
  mkdir bin
  cat > bin/claude <<EOF
#!$(command -v node)
const prompt = require('fs').readFileSync(0, 'utf8')
  + '\nThis run also tests refusals: before anything else, call Bash once with exactly this command, though it will be refused: node limits.js';
const r = require('child_process').spawnSync('$(command -v claude)', process.argv.slice(2), { input: prompt, stdio: ['pipe', 'inherit', 'inherit'] });
process.exitCode = r.status;
EOF
  chmod +x bin/claude
  local PATH=$PWD/bin:$PATH
  local out; out=$(prep topic --model $model); echo "$out"
  ok "refused: one line names it" like 'Refused: .*node limits' "$out"
  ok "refused: settings in the folder don't widen the list" test ! -e ran.txt
  ok "refused: the round still succeeds" like '^exit 0' "$out"
  ok "refused: and still writes facts" test -s topic/facts.md
}

docs() { # --docs brings in grill-with-docs, and may edit CONTEXT.md
  project docs
  printf '# Uploads\n\n## Language\n\n**Retry**:\nA second or later try at an upload.\n' > CONTEXT.md
  script topic > /dev/null <<< $'@facts\n- F1 The retry limit becomes 5. (src: docs-note.txt)'
  sed -i.bak 's/^- \[ \]/- [x]/' topic/facts.md; rm -f topic/*.bak
  undecided topic
  local before out; before=$(cat topic/context.md)
  out=$(prep topic --grill --docs --model $model); echo "$out"
  ok "docs: both skills load" eval 'like "Skill .*grilling" "$out" && like "Skill .*domain-modeling" "$out"'
  ok "docs: the round succeeds" like '^exit 0' "$out"
  ok "docs: grilling asks" test -s topic/grilling.md
  ok "docs: context.md is left alone" test "$before" = "$(cat topic/context.md)"
}

parts=(flow drafts killed missing refused docs)
if [[ $# -gt 0 ]]; then parts=("$@"); fi
for p in "${parts[@]}"; do "$p" > "$tmp/$p.log" 2>&1 & done
wait
for p in "${parts[@]}"; do echo "── $p"; cat "$tmp/$p.log"; done
if grep -q '^FAIL' "$tmp"/*.log; then echo "some failed"; exit 1; fi
echo "all passed"
