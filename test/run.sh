#!/usr/bin/env bash
# Tests for the prep command that need no model and cost nothing.
#
#   bash test/run.sh
#
# First with claude missing from the PATH, so a run that tried to call it would
# fail. Then with a stand-in for claude, to check what the command passes on,
# reports and remembers. test/run-real.sh covers the real claude.
set -uo pipefail
unset PREP_COMMIT

repo="$(cd "$(dirname "$0")/.." && pwd)"
node=$(command -v node)
tmp=$(cd "$(mktemp -d)" && pwd -P)
trap 'rm -rf "$tmp"' EXIT
cd "$tmp"
bare=/usr/bin:/bin
if PATH=$bare command -v claude > /dev/null; then echo "claude is in $bare; can't hide it"; exit 1; fi

fail=0
check() { # check <label> <expected> <actual>
  if [[ $2 == "$3" ]]; then echo "ok   $1"; else
    fail=1; printf 'FAIL %s\n--- expected\n%s\n--- actual\n%s\n---\n' "$1" "$2" "$3"
  fi
}
has() { # has <label> <expected part> <actual>
  if [[ $3 == *"$2"* ]]; then echo "ok   $1"; else
    fail=1; printf 'FAIL %s\n--- expected to contain\n%s\n--- actual\n%s\n---\n' "$1" "$2" "$3"
  fi
}
path=$bare
raw() { PATH=$path "$node" "$repo/skills/fact-prep/prep-run.js" "$@" 2>&1; echo "exit $?"; }
prep() { raw "$@" < /dev/null; }
script() { "$node" "$repo/skills/fact-prep/prep.js" "$@"; }
sub() { sed "$1" "$2" > "$tmp/sub.out" && cat "$tmp/sub.out" > "$2"; }
missing='claude is not on the PATH'

# ── No claude ────────────────────────────────────────────────────────────────
has "unknown flag" $'unknown flag --verify\nusage: claude-fact-prep [folder]' "$(prep t --verify)"
has "--model without a name" '--model needs a name' "$(prep t --model)"
has "--effort with a wrong level" '--effort needs one of: low, medium, high, xhigh, max' "$(prep t --effort huge)"
has "--fresh with --resume" 'pick one' "$(prep t --fresh --resume)"
has "two folders" 'one topic folder at a time' "$(prep a b)"
has "help" 'exit 0' "$(prep --help)"
out=$(prep nowhere)
has "no context.md: says how to start" 'write what it is about in <folder>/context.md' "$out"
has "no context.md: exits 1" 'exit 1' "$out"
check "no context.md: creates nothing" '' "$(ls -A)"

out=$(echo 'Retry uploads.' | raw new)
has "piped text saved" 'Saved the piped text as context.md.' "$out"
has "a new topic does need claude" "$missing" "$out"
check "context.md" 'Retry uploads.' "$(cat new/context.md)"
check "a missing claude isn't an interruption" 'no' "$([[ -e new/.prep-state.json ]] && echo yes || echo no)"
out=$(echo 'Other text.' | raw new)
has "piped text never replaces context.md" 'already exists, so the piped text was not saved' "$out"
check "context.md unchanged" 'Retry uploads.' "$(cat new/context.md)"

mkdir t; echo 'About retries.' > t/context.md
script t > /dev/null <<'EOF'
@facts
- F1 One.
@questions
Q1 Who decides?
-> Product
Q2 Which limit?
-> 5
EOF
before=$(cat t/*.md)
check "nothing new" 'Open: Q1–Q2. Unconfirmed: F1.
Nothing new to send.
exit 0' "$(prep t)"
check "nothing new: from inside the folder" 'Open: Q1–Q2. Unconfirmed: F1.
Nothing new to send.
exit 0' "$(cd t && prep)"
check "nothing new: files unchanged" "$before" "$(cat t/*.md)"
out=$(prep t --grill)
has "--grill without a terminal: lists what's open" 'Open: Q1–Q2. Unconfirmed: F1' "$out"
has "--grill without a terminal: says to drop the pipe" 'Run it again without the pipe' "$out"
if command -v python3 > /dev/null; then
  cat > askpty.py <<'EOF'
import os, pty, sys
sent = [False]
def read(fd):
    data = os.read(fd, 1024)
    if b'[y/n]' in data and not sent[0]:
        sent[0] = True
        os.write(fd, sys.argv[1].encode() + b'\n')
    return data
sys.exit(os.waitstatus_to_exitcode(pty.spawn(sys.argv[2:], read)) if hasattr(os, 'waitstatus_to_exitcode') else pty.spawn(sys.argv[2:], read) >> 8)
EOF
  tty() { local a=$1; shift; PATH=$path "$py" askpty.py "$a" "$node" "$repo/skills/fact-prep/prep-run.js" "$@" < /dev/null; echo "exit $?"; }
  py=$(command -v python3)
  out=$(tty n t --grill)
  has "n at the warning" 'Grilling not started.' "$out"
  has "n at the warning exits 0" 'exit 0' "$out"
  has "y goes on to claude" "$missing" "$(tty y t --grill)"
  # Nothing open or unconfirmed, but a correction or an unclear PM reply is waiting.
  mkdir warn; script warn/a > /dev/null <<< $'@facts\n- F1 One.'
  echo 'CORRECTION F1: two' >> warn/a/facts.md
  out=$(tty n warn/a --grill | tr -d '\r')
  has "--grill asks about a correction" $'Open: none.\nTo record:\n  F1 CORRECTION: two' "$out"
  script warn/b > /dev/null <<< $'@facts\n- F1 One.'
  sub 's/- \[ \]/- [x]/' warn/b/facts.md
  echo 'PM-UNCLEAR b/Q1 (Dana, teams, 2026-12-16): "Which?"' > warn/pm-inbox.md
  out=$(tty n warn/b --grill | tr -d '\r')
  has "--grill asks about an unclear PM reply" 'Q1 Which? (PM: Dana, teams, 2026-12-16)' "$out"
  has "and can be stopped there" 'Grilling not started.' "$out"
else
  echo "skip the y/n warning (needs python3)"
fi

sub 's/^ANSWER Q1:$/ANSWER Q1: pm/' t/questions.md
check "pm needs no model" 'Q1 waiting on PM.
Open: Q2. Waiting on PM: Q1. Unconfirmed: F1.
Nothing new to send.
exit 0' "$(prep t)"
check "pm is written down" '#t Q1 Who decides? [Product]' "$(cat pm-questions.md)"
sub 's/^ANSWER Q2:$/ANSWER Q2: 7/' t/questions.md
has "a new answer does need claude" "$missing" "$(prep t)"

mkdir done; script done > /dev/null <<< $'@facts\n- F1 One.'
sub 's/- \[ \]/- [x]/' done/facts.md
has "fact-prep finished" 'Next: claude-fact-prep --grill' "$(prep done)"
printf '### Batch 2\n' > done/grilling.md
has "grilling finished" 'Next: run the verify skill' "$(prep done)"
has "--grill changes nothing once grilling started" 'Next: run the verify skill' "$(prep done --grill)"
sub 's/^ANSWER Q2: 7$/ANSWER Q2: 8/' t/questions.md
for f in verify.md spec.md; do
  cp -R t "v-$f"; echo x > "v-$f/$f"
  out=$(prep "v-$f")
  has "$f: verify has started" "Verify has started ($f exists)" "$out"
  has "$f: never calls claude" 'exit 0' "$out"
done
mkdir broken; echo x > broken/context.md; echo '{' > broken/.prep-state.json
has "a broken state file is named" "broken/.prep-state.json can't be read" "$(prep broken)"
sleep 30 & other=$!
printf '{"host":"%s","pid":%s,"child":0}' "$("$node" -p 'os.hostname()')" "$other" > t/.prep-run.lock
has "another run is going" 'Another run of t is still going' "$(prep t)"
kill $other; wait $other 2> /dev/null
has "a dead run's lock is taken over" "$missing" "$(prep t)"
check "the lock is released" 'no' "$([[ -e t/.prep-run.lock ]] && echo yes || echo no)"

# ── A stand-in for claude ────────────────────────────────────────────────────
# Logs its arguments and prompt, then plays $tmp/play.js.
mkdir bin temp; export TMPDIR=$tmp/temp
cat > bin/claude <<EOF
#!$node
const fs = require('fs');
const a = process.argv.slice(2);
const at = (f) => (a.includes(f) ? a[a.indexOf(f) + 1] : '');
const settings = JSON.parse(fs.readFileSync(at('--settings'), 'utf8'));
fs.writeFileSync('$tmp/call.json', JSON.stringify({ a, settings, prompt: fs.readFileSync(0, 'utf8') }));
const say = (o) => console.log(JSON.stringify(o));
const ran = () => { tool('p', 'Bash', { command: 'node /x/prep.js /x < /dev/null' }); say({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'p', content: 'Open: none.' }] } }); };
const result = (cost, extra = {}) => say({ type: 'result', subtype: 'success', is_error: false, total_cost_usd: cost,
  permission_denials: [], structured_output: { more_questions: false, warnings: [] }, ...extra });
const tool = (id, name, input) => say({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name, input }] } });
if (!fs.existsSync('$tmp/norun')) ran();
eval(fs.readFileSync('$tmp/play.js', 'utf8'));
EOF
chmod +x bin/claude
path=$tmp/bin:$bare
mkdir home home/.claude
echo '{"permissions":{"allow":["Bash(touch:*)"],"deny":["Read(~/.ssh/**)"]},"env":{"A":"1"},"hooks":{"x":1}}' > home/.claude/settings.json
for s in grill-with-docs domain-modeling; do mkdir -p "home/.claude/skills/$s"; echo x > "home/.claude/skills/$s/SKILL.md"; done
export HOME=$tmp/home
call() { "$node" -e "const c = require('$tmp/call.json'); const at = (f) => c.a[c.a.indexOf(f) + 1]; console.log($1)"; }
state() { "$node" -e "const s = require('$tmp/$1/.prep-state.json'); console.log($2)"; }

cat > play.js <<EOF
tool('1', 'Read', { file_path: process.cwd() + '/src/a.ts', offset: 10 });
tool('2', 'Bash', { command: 'touch x' });
say({ type: 'system', subtype: 'permission_denied', tool_use_id: '2', tool_name: 'Bash' });
tool('3', 'Bash', { command: "node $repo/skills/fact-prep/prep.js /x <<'EOF'\n@facts\n- F1 One.\nEOF" });
tool('4', 'StructuredOutput', {});
require('child_process').execFileSync(process.execPath, ['$repo/skills/fact-prep/prep.js', '$tmp/new'], { input: '@facts\n- F1 One.\n@questions\nQ1 Why?\n-> none\n' });
result(0.02, { permission_denials: [{ tool_name: 'Bash', tool_use_id: '2', tool_input: { command: 'touch x' } }],
  structured_output: { warnings: [{ kind: 'contradiction', text: 'Q1 and Q2 disagree.' }] } });
EOF
mkdir new/below
for d in new new/below; do
  out=$(cd $d && prep "$tmp/new" --model sonnet)
  has "the first session can't start in $d" "Run this again from the folder the topic's paths are relative to" "$out"
done
check "and claude isn't called" no "$([[ -e call.json ]] && echo yes || echo no)"
rmdir new/below
echo 'Terms: docs/GLOSSARY.md' > prep-context.md
check "a first round" "Fact-prep, sonnet, high effort, new session
Working folder: $tmp"'
  prep.js status
  Read src/a.ts:10
  Run touch x
  Refused: Run touch x
  prep.js @facts

Warning (contradiction): Q1 and Q2 disagree.
Open: Q1. Unconfirmed: F1.
Estimated cost: $0.020 this round, $0.020 for the topic
exit 0' "$(prep new)"
has "prompt: skill and mode" '/fact-prep:fact-prep Headless run.' "$(call c.prompt)"
has "prompt: the headless rules" 'Nobody can answer in chat' "$(call c.prompt)"
check "effort: fact-prep's default" high "$(call "at('--effort')")"
check "fact-prep isn't asked about more questions" '["warnings"]' "$(call "JSON.stringify(JSON.parse(at('--json-schema')).required)")"
has "prompt: shared context" "Before anything else, read $tmp/prep-context.md. Its paths are relative to $tmp." "$(call c.prompt)"
has "prompt: topic folder" "Topic folder: $tmp/new" "$(call c.prompt)"
check "settings: only deny rules and sign-in carry over" '{"disableBundledSkills":true,"env":{"A":"1"},"permissions":{"deny":["Read(~/.ssh/**)"]}}' "$(call 'JSON.stringify(c.settings)')"
check "settings: no source is loaded" '[""]' "$(call "JSON.stringify([at('--setting-sources')])")"
check "tools: fact-prep" 'Read,Grep,Glob,Bash,Skill' "$(call "at('--tools')")"
check "--reply is refused in every spelling that is allowed" 'true' "$(call "(() => {
  const allowed = c.a.filter((x) => /^Bash\(node .*:\*\)\$/.test(x) && !x.includes(' --reply:'));
  const denied = c.a.slice(c.a.indexOf('--disallowedTools'));
  return allowed.length > 1 && allowed.every((x) => denied.includes(x.replace(/:\*\)\$/, ' --reply:*)')));
})()")"
check "no temp settings left" '0' "$(ls "$TMPDIR" | wc -l | tr -d ' ')"

id=$(state new "s.sessions['fact-prep'].id")
# An answer the model can't record isn't sent twice; one typed meanwhile is.
sub 's/^ANSWER Q1:$/ANSWER Q1: yes/' new/questions.md
cat > play.js <<EOF
fs.appendFileSync('$tmp/new/facts.md', 'CORRECTION F1: typed meanwhile\n');
result(0.03, { structured_output: { more_questions: false, warnings: [{ kind: 'unplaced', text: 'Q1 has no recommendation to accept.' }] } });
EOF
out=$(prep new)
has "a second fact-prep round resumes the session" 'Fact-prep, sonnet, high effort, resumed session' "$out"
check "the working folder is printed once" 0 "$(grep -c '^Working folder' <<< "$out")"
check "a resumed session isn't told again" 'false' "$(call "c.prompt.includes('prep-context.md')")"
check "the same session" "$id" "$(call "at('--resume')")"
has "cost adds up" '$0.010 this round, $0.030 for the topic' "$out"
echo 'result(0.04)' > play.js
has "a skipped line is reported" "the model didn't say why" "$(cd new && prep)"
check "from inside the topic, a later run uses the saved folder" "$tmp" "$(state new s.cwd)"
echo "result(0.05, { structured_output: { more_questions: false, warnings: [{ kind: 'unplaced', text: 'Q1 is unclear.' }] } })" > play.js
has "an answer typed during a run is sent next" 'resumed session' "$(prep new)"
out=$(prep new)
has "a line that can't be recorded isn't sent again" 'Already sent' "$out"
has "and costs nothing" 'Nothing new to send.' "$out"

# Interrupted, resumed, gone. A resumed session reports its running total.
script new > /dev/null <<< $'@facts\n- F2 Two. (Q1) (replaces F1)'
sub 's/- \[ \] \*\*F2/- [x] **F2/' new/facts.md
echo "say({ type: 'result', subtype: 'error', is_error: true, total_cost_usd: 0.05, result: 'API is down', errors: [] }); process.exitCode = 1;" > play.js
out=$(prep new --grill --model opus)
has "nothing open: grilling starts without asking" 'Grilling, opus, new session' "$out"
has "a failed run shows its error" 'API is down' "$out"
has "a failed run says what to do" 'Run the same command again' "$out"
has "a failed run counts its cost" '$0.050 this round, $0.10 for the topic' "$out"
has "a failed run exits 1" 'exit 1' "$out"
has "a new grilling session is told too" "read $tmp/prep-context.md" "$(call c.prompt)"
rm prep-context.md
id=$(state new s.sessions.grilling.id)
check "effort: grilling leaves it to claude" false "$(call "c.a.includes('--effort')")"
check "grilling is asked about more questions" '["more_questions","warnings"]' "$(call "JSON.stringify(JSON.parse(at('--json-schema')).required)")"
check "tools: grilling" 'Read,Grep,Glob,Bash,Skill,Task' "$(call "at('--tools')")"
echo "result(0.08)" > play.js
out=$(prep new)
has "the next run picks it up" 'The last grilling round was interrupted; picking it up.' "$out"
has "the model is remembered" 'Grilling, opus, resumed session' "$out"
has "only the difference is added" '$0.030 this round, $0.13 for the topic' "$out"
check "same session" "$id" "$(call "at('--resume')")"
echo 'COMMENT F2: why?' >> new/facts.md
echo "console.error('No conversation found with session ID: x'); process.exitCode = 1;" > play.js
out=$(prep new)
has "a missing session says so" "can't be resumed" "$out"
has "a missing session points to --fresh" '--fresh' "$out"
check "a missing session isn't an interruption" 'null' "$(state new s.round)"
echo "result(0.01)" > play.js
has "--fresh overrides resuming" 'Grilling, opus, low effort, new session' "$(prep new --fresh --docs --effort low)"
check "--effort is remembered" low "$(state new s.efforts.grilling)"
has "--docs: the skill" '/grill-with-docs:grill-with-docs Headless run.' "$(call c.prompt)"
has "--docs: edits allowed" 'Edit(**/CONTEXT.md)' "$(call "c.a.join(' ')")"
echo "result(0.01, { structured_output: { more_questions: 'maybe' } })" > play.js
echo 'COMMENT F2: and how?' >> new/facts.md
has "a malformed result is an error" 'without the result this command asks for' "$(prep new)"
echo "result(0.01)" > play.js
echo 'COMMENT F2: again?' >> new/facts.md; touch norun
prep new --fresh > /dev/null
out=$(prep new)
has "a round that never ran prep.js fails" 'without running prep.js' "$out"
has "and is picked up again" 'interrupted; picking it up' "$out"
rm norun
has "--fresh after an interruption warns about comments" 'shows each comment once' "$(prep new --fresh)"

# ── Draft facts ──────────────────────────────────────────────────────────────
mkdir draft; echo 'About drafts.' > draft/context.md
play() { cat > play.js <<EOF
require('child_process').execFileSync(process.execPath, ['$repo/skills/fact-prep/prep.js', '$tmp/draft'],
  { input: '$1' });
result(0.01, { structured_output: { more_questions: $2, warnings: [] } });
EOF
}
play '@grill\nG1 Who decides?\n-> Product\n@drafts\nG1 Product decides.\n' false
has "drafted: says no round is needed" 'no more questions. Your answers are then recorded without another model round.' "$(prep draft --grill)"
sub 's/^ANSWER G1:$/ANSWER G1: Product/' draft/grilling.md
rm call.json
check "all accepted: finishes without claude" 'Every recommendation accepted: G1 recorded as F1.
Open: none.
Grilling has nothing left to ask. Next: run the verify skill in a new Opus session.
exit 0' "$(prep draft --grill)"
check "claude was not called" no "$([[ -e call.json ]] && echo yes || echo no)"
check "and the fact is written" '- [x] **F1** Product decides. (G1)' "$(grep F1 draft/facts.md)"
rm -rf draft; mkdir draft; echo x > draft/context.md
play '@grill\nG1 Who decides?\n-> Product\n@drafts\nG1 Product decides.\n' true
prep draft --grill > /dev/null
check "drafts are dropped when more questions would follow" 0 "$(grep -c '^Draft fact' draft/grilling.md)"
rm -rf draft; mkdir draft; echo x > draft/context.md
play '@grill\nG1 Who decides?\n-> Product\n' false
has "no drafts: says a round is needed" 'Recording your answers still takes a model round.' "$(prep draft --grill)"

# ── Answers changed during a round ───────────────────────────────────────────
mkdir mid; script mid > /dev/null <<'EOF'
@questions
Q1 Which limit?
-> 5
Q2 Who decides?
-> Product
Q3 Which colour?
-> Red
Q4 Which size?
-> Small
Q5 Which day?
-> Monday
EOF
script --reply mid > /dev/null <<< $'Q1 yes\nQ2 yes\nQ3 yes\nQ5 pm'
echo 'PM-ANSWER mid/Q5 (Dana, teams, 2026-12-16): "Friday"' > pm-inbox.md
cat > play.js <<EOF
const prepjs = (input) => require('child_process').execFileSync(process.execPath, ['$repo/skills/fact-prep/prep.js', '$tmp/mid'], { input });
prepjs('');
const f = '$tmp/mid/questions.md';
fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace('ANSWER Q1: yes', 'ANSWER Q1: 7\\nat most')
  .replace('ANSWER Q3: yes', 'ANSWER Q3: Blue').replace('ANSWER Q4:', 'ANSWER Q4: Large'));
prepjs('@facts\\n- F1 The limit is 5. (Q1)\\n- F2 Product decides. (Q2)\\n- F3 On Friday. (Q5)\\n@oos\\nQ3\\n');
result(0.01);
EOF
out=$(prep mid)
check "an answer changed mid-round is named, with its fact" \
  'You changed the answer to Q1 during this round, but F1 already closed it and may rest on the old answer. If so, correct F1.' "$(grep '^You changed' <<< "$out")"
check "one that is still open just goes out next" 'Q4 ANSWER: Large' "$(script --peek mid | grep '^Q')"
rm pm-inbox.md

# ── Waiting between rounds ───────────────────────────────────────────────────
if command -v python3 > /dev/null; then
  mkdir wait; echo 'About waiting.' > wait/context.md
  cat > play.js <<EOF
const dir = '$tmp/wait';
const n = fs.existsSync(dir + '/facts.md') ? 2 : 1;
require('child_process').execFileSync(process.execPath, ['$repo/skills/fact-prep/prep.js', dir],
  { input: n === 1 ? '@facts\\n- F1 One.\\n' : '@facts\\n- F2 Two. (replaces F1)\\n' });
result(n * 0.01);
EOF
  # Each time the command waits, runs the next step, then presses Enter; after the last, Ctrl+C.
  cat > waits.py <<'EOF'
import os, pty, subprocess, sys
steps = sys.argv[1].split('|')
seen = [b'']
def read(fd):
    data = os.read(fd, 1024)
    seen[0] += data
    if b'(Ctrl+C stops). ' in seen[0]:
        seen[0] = b''
        if steps:
            subprocess.run(steps.pop(0), shell=True)
            os.write(fd, b'\n')
        else:
            os.write(fd, b'\x03')
    return data
pty.spawn(sys.argv[2:], read)
EOF
  out=$(PATH=$path "$py" waits.py 'echo "CORRECTION F1: two" >> wait/facts.md|true' "$node" "$repo/skills/fact-prep/prep-run.js" wait < /dev/null | tr -d '\r')
  check "waits, sends the answer to the same session, waits again" 'Fact-prep, haiku, high effort, new session
Fact-prep, haiku, high effort, resumed session
Nothing new to send.
Stopped. The same command goes on from here.' "$(grep -E '^(Fact-prep|Nothing new|Stopped)' <<< "$out")"
  check "one session throughout" "$(state wait "s.sessions['fact-prep'].id")" "$(call "at('--resume')")"
  has "and stops when all is settled" 'Next: claude-fact-prep --grill' \
    "$(PATH=$path "$py" waits.py "sed -i.bak 's/^- \\[ \\]/- [x]/' wait/facts.md" "$node" "$repo/skills/fact-prep/prep-run.js" wait < /dev/null)"
fi

# ── Windows' command script ──────────────────────────────────────────────────
mkdir -p "win/node_modules/@anthropic-ai/claude-code"; touch "win/node_modules/@anthropic-ai/claude-code/cli.js" win/node.exe
printf '@ECHO off\r\nIF EXIST "%%dp0%%\\node.exe" (\r\n  SET "_prog=%%dp0%%\\node.exe"\r\n)\r\n"%%_prog%%"  "%%dp0%%\\node_modules\\@anthropic-ai\\claude-code\\cli.js" %%*\r\n' > win/claude.cmd
check "claude.cmd: runs what it points to" "$tmp/win/node_modules/@anthropic-ai/claude-code/cli.js" \
  "$("$node" -p "require('$repo/skills/fact-prep/prep-run.js').findClaude({ Path: '$tmp/win' }, 'win32').args[0]")"

if [[ $fail -eq 0 ]]; then echo "all passed"; else exit 1; fi
