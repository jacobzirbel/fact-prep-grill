#!/usr/bin/env bash
# prep.sh: the only write path for fact-prep and grilling.
#
#   bash ~/.claude/skills/fact-prep/prep.sh <task folder>/.prep/<ticket> <<'EOF'
#   @facts
#   - F20 Retries live in the client. (Q4)
#   - F21 Retries are per-user. (replaces F12)
#   @questions
#   Q6 Who owns retry limits?
#   Product or engineering?
#   -> Product
#   Q7 Where should retry state live?
#   A) Client memory: simple, but lost on reload
#   B) Server table: survives reload, needs a migration
#   -> B, because reload loss breaks the main flow.
#   @pm
#   Q3 Who sets the retry cap? [Product]
#   @oos
#   F15
#   Q5
#   Bulk retry UI
#   EOF
#
# The model numbers new facts and questions itself, going on from the
# "Next:" numbers in the status line; prep.sh refuses a batch that skips or
# repeats a number. A new ticket starts at F1, Q1, G1.
# Each new fact is written "- F5 <fact>" and gets an unticked box:
# "- [ ] **F5** ...". Only the user ticks it, once they have read the fact
# and agree.
# Questions are written plain: a "Q6 <title>" line, then body lines ("A) ..."
# for options), then one "-> <recommendation>" line. prep.sh adds the emoji,
# bold, blank lines, "ANSWER Qn:" line and "---" separators.
# @grill takes the same shape as @questions, numbered G, for grilling.
# Status line and "To record:" name facts and questions by number only; the
# model numbered them, so it doesn't need their text back.
#
# The user writes in the files:
#   ANSWER Qn: <text>      after the question, in questions.md (Gn: grilling.md)
#   CORRECTION Fn: <text>  in facts.md, on a fact that is wrong
#   COMMENT Fn: <text>     in facts.md, on a ticked fact
#
# One call per message. Every section is optional; with no input it only
# prints status. It checks everything first and writes nothing if any check
# fails. Then it:
#   - appends @facts, @questions and @grill to facts.md, questions.md and
#     grilling.md under one "### Batch N" header
#   - strikes every fact named by "(replaces Fn)"
#   - appends each @pm line to pm-questions.md as "#<ticket> <line>"
#   - for an @oos fact number, marks the fact "(out of scope)" and logs its
#     text; a question number logs its title; any other line is logged as is
#   - prints what it wrote, the status line, and under "To record:" what the
#     user wrote in the files that is not recorded yet: answers on open
#     questions, corrections on live facts, and comments not printed before.
#     A printed comment is marked "COMMENT Fn (seen):", so it prints once.
#     Two kinds print on every call until the user fixes them: a correction
#     or comment naming a fact that isn't in facts.md ("F99 (not in
#     facts.md) ..."), and one in the wrong shape ("? unparsed: <line>").
#     A tick may be [x] or [X].
#   - commits the touched files if the task folder is in a git repo
# Status line:
#   Open:            questions not closed and not waiting on PM
#   Waiting on PM:   questions logged in pm-questions.md
#   Unconfirmed:     live facts with neither a tick nor a correction
#   Next:            the numbers the next new fact, Q and G question take
# A question is closed once a fact ends in (Qn) or (Gn), or it is logged in
# out-of-scope.md. A fact is live until it is struck or out of scope.
# pm-questions.md and out-of-scope.md live in .prep/, shared by the tickets
# beside them.
#
#   prep.sh --peek <task folder>/.prep/<ticket>
# prints the status line and "To record:" without reading stdin, marking
# comments seen, or writing anything. Its "To record:" lines also quote the
# fact's text or the question's title, for a person reading them. The editor
# extension uses it; a model never should, since a comment it peeks at would
# print again.
set -euo pipefail
export LC_ALL=C

die() { echo "prep.sh: $*" >&2; exit 1; }

(( BASH_VERSINFO[0] > 4 || (BASH_VERSINFO[0] == 4 && BASH_VERSINFO[1] >= 3) )) \
  || die "needs bash 4.3 or later, got $BASH_VERSION"

peek=0
if [[ ${1-} == --peek ]]; then peek=1; shift; fi
[[ $# -eq 1 ]] || die "usage: prep.sh [--peek] <task folder>/.prep/<ticket> < batch"
ticket_dir=${1%/}
ticket=$(basename "$ticket_dir")
prep_dir=$(dirname "$ticket_dir")
[[ $(basename "$prep_dir") == .prep ]] || die "path must end in .prep/<ticket>, got $1"
root=$(dirname "$prep_dir")
[[ -d $root ]] || die "task folder $root does not exist"
root=$(cd "$root" && pwd)
ticket_dir=$root/.prep/$ticket

facts_file=$ticket_dir/facts.md
questions_file=$ticket_dir/questions.md
grill_file=$ticket_dir/grilling.md
pm_file=$root/.prep/pm-questions.md
oos_file=$root/.prep/out-of-scope.md

touched=()

# ── Read the sections ─────────────────────────────────────────────────────────
facts="" questions="" grill="" pm="" oos="" section=""
while [[ $peek -eq 0 ]] && { IFS= read -r line || [[ -n $line ]]; }; do
  case $line in
    @facts|@questions|@grill|@pm|@oos) section=${line#@}; continue ;;
  esac
  [[ -n $section ]] || { [[ -z ${line//[[:space:]]/} ]] && continue; die "text before the first @section: $line"; }
  printf -v "$section" '%s%s\n' "${!section}" "$line"
done

trim_blank() { sed -e '/./,$!d' | sed -e ':a' -e '/^\n*$/{$d;N;ba' -e '}'; }
facts=$(printf '%s' "$facts" | trim_blank)
questions=$(printf '%s' "$questions" | trim_blank)
grill=$(printf '%s' "$grill" | trim_blank)

render() { # render <Q|G> <section> <first number>: plain questions on stdin -> numbered markdown
  awk -v p="$1" -v sec="$2" -v num="$3" '
    function die(m) { print "prep.sh: " m > "/dev/stderr"; bad = 1; exit 1 }
    function flushq(  i, s, line, opt, prevopt) {
      if (id == "") return
      if (rec == "") die(id " has no '\''-> <recommendation>'\'' line")
      if (count++) printf "\n---\n\n"
      s = "❓ **" id "** - **" title "**:"
      i = 1
      if (nb >= 1 && body[1] !~ /^[A-Z]\) /) { s = s " " body[1]; i = 2 }
      print s
      prevopt = 0
      for (; i <= nb; i++) {
        line = body[i]
        opt = (line ~ /^[A-Z]\) /)
        if (opt) line = "- **" substr(line, 1, 2) "**" substr(line, 3)
        if (!(opt && prevopt)) print ""
        print line
        prevopt = opt
      }
      printf "\n➡️ %s\n\nANSWER %s:\n", rec, id
      id = ""
    }
    { sub(/\r$/, "") }
    /^[ \t]*$/ { next }
    index($0, "❓") || index($0, "➡️") || /^ANSWER / { die("write questions plain; prep.sh adds the formatting: " $0) }
    $0 ~ ("^" p "[0-9]+ ") {
      n = substr($0, 2); sub(/ .*/, "", n)
      if (n != num "") die("questions must continue from " p num ", got " p n)
      flushq(); id = p (num++); title = substr($0, length(id) + 2); nb = 0; rec = ""; inrec = 0; next
    }
    $0 ~ ("^" p " ") { die("number each question; the next is " p num ": " $0) }
    /^[QG][0-9]* / { die("@" sec " takes " p " questions, got: " $0) }
    id == "" { die("text before the first question in @" sec ": " $0) }
    /^->/ {
      if (rec != "") die(id " has more than one -> line")
      rec = $0; sub(/^->[ \t]*/, "", rec); inrec = 1; next
    }
    inrec { rec = rec "\n\n" $0; next }
    { body[++nb] = $0 }
    END { if (!bad) flushq() }'
}

# ── Helpers ───────────────────────────────────────────────────────────────────
# Regexes used with [[ =~ ]] live in variables: bash mangles backslashes
# inside bracket expressions written inline.
box_re='^- \[[ xX]]'                          # a fact line that brings its own box
new_fact_re='^- \[ ] \*\*F([0-9]+)\*\* .+'    # a fact line as prep.sh boxes it
plain_fact_re='^- F([0-9]+) (.+)'             # a fact line as the model writes it

highest() { # highest <regex> <files...>: the largest number the regex matches, 0 if none
  local re=$1 n; shift
  n=$(cat -- "$@" 2>/dev/null | grep -oE "$re" | grep -oE '[0-9]+' | sort -n | tail -1) || true
  echo "${n:-0}"
}

qfile() { # qfile <Q|G>: the file that holds that kind of question
  if [[ $1 == Q ]]; then echo "$questions_file"; else echo "$grill_file"; fi
}

fact_line() { # fact_line <n>: prints the fact's line from facts.md, or nothing
  [[ -f $facts_file ]] || return 0
  grep -E "^- \[[ xX]] (~~)?\*\*F$1\*\* " "$facts_file" || true
}

question_line() { # question_line <Q|G> <n>: prints the question's line from its file, or nothing
  local f; f=$(qfile "$1")
  [[ -f $f ]] || return 0
  grep -E "^❓ \*\*$1$2\*\*" "$f" || true
}

exists() { # exists <Q|G> <n>: in its file, or in this batch
  local in=$questions
  [[ $1 == G ]] && in=$grill
  [[ -n $(question_line "$1" "$2") ]] || grep -qE "^❓ \*\*$1$2\*\*" <<< "$in"
}

logged() { # logged <file> <Q|G> <n>: is "#<ticket> <Q|G><n> " in the shared file?
  [[ -f $1 ]] && grep -qE "^#$ticket $2$3( |$)" "$1"
}

closed() { # closed <Q|G> <n>: answered by a fact, or out of scope
  if [[ -f $facts_file ]] && grep -qE "^- \[[ xX]] .*\($1$2\)" "$facts_file"; then return 0; fi
  logged "$oos_file" "$1" "$2"
}

facts_scan() { # facts_scan <unconfirmed|record|comments>: read facts.md
  #   unconfirmed  numbers of live facts with neither a tick nor a correction
  #   record       the "To record:" lines for corrections and unseen comments
  #   comments     numbers of the facts whose unseen comments "record" prints
  [[ -f $facts_file ]] || return 0
  awk -v mode="$1" -v titles="$peek" '
    { sub(/\r$/, "") }
    /^- \[[ xX]] (~~)?\*\*F[0-9]+\*\* / {
      id = $0; sub(/^- \[[ xX]] (~~)?\*\*/, "", id); sub(/\*\*.*/, "", id)
      t = $0; sub(/^- \[[ xX]] (~~)?\*\*F[0-9]+\*\* /, "", t)
      if (sub(/~~ replaced by /, " (struck, replaced by ", t)) t = t ")"
      if (!(id in text)) order[++nf] = id
      text[id] = t
      dead[id] = ($0 ~ /^- \[[ xX]] ~~/ || $0 ~ /\(out of scope\)$/)
      ticked[id] = ($0 ~ /^- \[[xX]]/)
      next
    }
    /^(CORRECTION|COMMENT) F[0-9]+:/ {
      kind = $0; sub(/ .*/, "", kind)
      id = $0; sub(/^[A-Z]+ /, "", id); sub(/:.*/, "", id)
      t = $0; sub(/^[^:]*:[ \t]*/, "", t)
      n++; nkind[n] = kind; nid[n] = id; ntext[n] = t
      if (kind == "CORRECTION") corrected[id] = 1
      next
    }
    # Something meant as a correction or comment, in the wrong shape:
    # indented, list-prefixed, lowercase, or missing its fact number.
    toupper($0) ~ /^[ \t>*-]*(\[[ X]] )?(CORRECTION|COMMENT)/ && $0 !~ /^COMMENT F[0-9]+ \(seen\):/ {
      unparsed[++nu] = $0
      next
    }
    END {
      if (mode == "unconfirmed") {
        for (i = 1; i <= nf; i++) {
          id = order[i]
          if (!dead[id] && !ticked[id] && !corrected[id]) print substr(id, 2)
        }
        exit
      }
      for (i = 1; i <= n; i++) {
        id = nid[i]
        if (!(id in text)) {
          if (mode == "record") print id " (not in facts.md) " nkind[i] ": " ntext[i]
          continue
        }
        # A correction is moot once its fact is struck or out of scope; a
        # comment still prints once.
        if (dead[id] && nkind[i] != "COMMENT") continue
        if (mode == "record") print id (titles == "1" ? " \"" text[id] "\"" : "") " " nkind[i] ": " ntext[i]
        else if (nkind[i] == "COMMENT") print substr(id, 2)
      }
      if (mode == "record") for (i = 1; i <= nu; i++) print "? unparsed: " unparsed[i]
    }' "$facts_file"
}

ranges() { # ranges <prefix> <sorted numbers...>: "Q1–Q3, Q7"
  local p=$1 out="" start="" prev=""; shift
  for n in "$@" ""; do
    if [[ -n $prev && $n == $((prev + 1)) ]]; then prev=$n; continue; fi
    if [[ -n $start ]]; then
      [[ -n $out ]] && out+=", "
      if [[ $start == "$prev" ]]; then out+="$p$start"; else out+="$p$start–$p$prev"; fi
    fi
    start=$n prev=$n
  done
  echo "$out"
}

join_comma() { local out="" x; for x in "$@"; do out+="${out:+, }$x"; done; echo "$out"; }

status_line() { # open questions, those waiting on PM, and unconfirmed facts
  [[ -f $facts_file || -f $questions_file || -f $grill_file ]] || return 0
  local p f n all open pmq unconf open_parts=() pm_parts=()
  for p in Q G; do
    f=$(qfile $p)
    [[ -f $f ]] || continue
    open=() pmq=()
    mapfile -t all < <(grep -oE "^❓ \*\*$p[0-9]+\*\*" "$f" | grep -oE '[0-9]+' | sort -n)
    for n in "${all[@]+"${all[@]}"}"; do
      if closed $p "$n"; then continue; fi
      if logged "$pm_file" $p "$n"; then pmq+=("$n"); continue; fi
      open+=("$n")
    done
    if [[ ${#open[@]} -gt 0 ]]; then open_parts+=("$(ranges $p "${open[@]}")"); fi
    if [[ ${#pmq[@]} -gt 0 ]]; then pm_parts+=("$(ranges $p "${pmq[@]}")"); fi
  done
  local line="Open: none"
  if [[ ${#open_parts[@]} -gt 0 ]]; then line="Open: $(join_comma "${open_parts[@]}")"; fi
  if [[ ${#pm_parts[@]} -gt 0 ]]; then line+=". Waiting on PM: $(join_comma "${pm_parts[@]}")"; fi
  mapfile -t unconf < <(facts_scan unconfirmed | sort -n)
  if [[ ${#unconf[@]} -gt 0 ]]; then line+=". Unconfirmed: $(ranges F "${unconf[@]}")"; fi
  echo "$line. $(next_ids)"
}

next_ids() { # the numbers the next new fact and questions must take
  echo "Next: F$(( $(highest '\*\*F[0-9]+\*\*' "$facts_file") + 1 )), Q$(( $(highest '^❓ \*\*Q[0-9]+\*\*' "$questions_file") + 1 )), G$(( $(highest '^❓ \*\*G[0-9]+\*\*' "$grill_file") + 1 ))."
}

pending() { # print "To record:", then mark the comments it printed as seen
  local p f id rest n keep=0 out="" scanned seen
  # Facts first: a correction can change what an answer rests on.
  scanned=$(facts_scan record)
  if [[ -n $scanned ]]; then out+=$scanned$'\n'; fi
  for p in Q G; do
    f=$(qfile $p)
    [[ -f $f ]] || continue
    while IFS=$'\037' read -r id rest; do
      if [[ -n $id ]]; then
        n=${id#"$p"}
        if closed $p "$n" || logged "$pm_file" $p "$n"; then keep=0; else keep=1; out+="$id $rest"$'\n'; fi
      elif [[ $keep -eq 1 ]]; then
        out+="  $rest"$'\n'
      fi
    done < <(awk -v p="$p" -v titles="$peek" '
      function flush(  i) {
        if (id != "") for (i = 1; i <= k; i++) print (i == 1 ? id "\037" (titles == "1" ? "\"" title[id] "\" " : "") "ANSWER: " : "\037") buf[i]
        id = ""; k = 0
      }
      { sub(/\r$/, "") }
      index($0, "❓ ") == 1 {
        flush(); inans = 0
        q = $0; sub(/^❓ \*\*/, "", q)
        qid = q; sub(/\*\*.*/, "", qid)
        t = q; sub(/^[^*]*\*\* - \*\*/, "", t); sub(/\*\*:.*/, "", t)
        title[qid] = t
        next
      }
      $0 ~ ("^ANSWER " p "[0-9]+:") {
        flush()
        s = $0; sub(/^ANSWER /, "", s); id = s; sub(/:.*/, "", id)
        sub(/^[^:]*:[ \t]*/, "", s)
        if (s != "") buf[++k] = s
        inans = 1; next
      }
      /^---[ \t]*$/ || /^### / { flush(); inans = 0; next }
      inans && $0 !~ /^[ \t]*$/ { buf[++k] = $0 }
      END { flush() }' "$f")
  done
  out=${out%$'\n'}
  if [[ -n $out ]]; then printf 'To record:\n%s\n' "$out"; fi

  [[ $peek -eq 0 ]] || return 0
  mapfile -t seen < <(facts_scan comments | sort -un)
  for n in "${seen[@]+"${seen[@]}"}"; do
    sed -i -E "s/^COMMENT F$n:/COMMENT F$n (seen):/" "$facts_file"
  done
  if [[ ${#seen[@]} -gt 0 ]]; then touched+=("$facts_file"); fi
}

commit() { # commit <message>: commit the touched files, if the task folder is in a git repo
  [[ ${#touched[@]} -gt 0 ]] || return 0
  git -C "$root" rev-parse --is-inside-work-tree >/dev/null 2>&1 || return 0
  local unique
  mapfile -t unique < <(printf '%s\n' "${touched[@]}" | sort -u)
  # autocrlf off: the files stay LF in the repo, and Git for Windows stops
  # warning about line endings on every call.
  { git -C "$root" -c core.autocrlf=false add -- "${unique[@]}" \
    && git -C "$root" -c core.autocrlf=false commit -q -m "$1" -- "${unique[@]}"; } \
    || echo "prep.sh: written, but the git commit failed" >&2
}

# ── Status only ───────────────────────────────────────────────────────────────
if [[ $peek -eq 1 ]]; then
  status_line
  pending
  exit 0
fi
if [[ -z $facts && -z $questions && -z $grill && -z ${pm//[[:space:]]/} && -z ${oos//[[:space:]]/} ]]; then
  [[ -f $facts_file || -f $questions_file || -f $grill_file ]] || die "nothing for $ticket yet, and nothing to write. A new ticket starts at F1, Q1, G1"
  status_line
  pending
  commit "#$ticket Comments seen."
  exit 0
fi

# ── Check ─────────────────────────────────────────────────────────────────────
if grep -qE '^### Batch' <<< "$facts$questions$grill"; then
  die "leave out '### Batch' headers; prep.sh writes them"
fi
new_facts=() replaces=() new_q=() new_g=() oos_facts=() oos_qs=()

# Check the model's numbers, box the new facts and format the questions.
if [[ -n $facts ]]; then
  n=$(highest '\*\*F[0-9]+\*\*' "$facts_file") boxed=""
  while IFS= read -r line; do
    [[ -z $line ]] && continue
    [[ ! $line =~ $box_re ]] || die "leave out the checkbox; prep.sh adds it: $line"
    [[ $line =~ $plain_fact_re ]] || die "a fact line must look like '- F$((n + 1)) <fact>', got: $line"
    [[ ${BASH_REMATCH[1]} == "$((n + 1))" ]] || die "facts must continue from F$((n + 1)), got F${BASH_REMATCH[1]}"
    n=$((n + 1))
    boxed+="- [ ] **F$n** ${BASH_REMATCH[2]}"$'\n'
  done <<< "$facts"
  facts=${boxed%$'\n'}
fi
if [[ -n $questions ]]; then
  questions=$(render Q questions "$(( $(highest '^❓ \*\*Q[0-9]+\*\*' "$questions_file") + 1 ))" <<< "$questions")
fi
if [[ -n $grill ]]; then
  grill=$(render G grill "$(( $(highest '^❓ \*\*G[0-9]+\*\*' "$grill_file") + 1 ))" <<< "$grill")
fi

seen_facts=""
if [[ -f $facts_file ]]; then
  seen_facts=$( { grep -E '^- \[[ xX]] \*\*F[0-9]+\*\* ' "$facts_file" || true; } \
    | sed -E 's/^- \[[ xX]] \*\*F[0-9]+\*\* //; s/ \(out of scope\)$//')$'\n'
fi
if [[ -n $facts ]]; then
  next=$(( $(highest '\*\*F[0-9]+\*\*' "$facts_file") + 1 ))
  while IFS= read -r line; do
    [[ -z $line ]] && continue
    [[ $line =~ $new_fact_re ]] || die "a fact line must look like '- [ ] **F$next** <fact>', got: $line"
    n=${BASH_REMATCH[1]}
    [[ $n -eq $next ]] || die "facts must continue from F$next, got F$n"
    new_facts+=("$n")
    next=$((n + 1))
    text=${line#*\*\* }
    if [[ $text =~ \(([QG])([0-9]+)\) ]]; then
      p=${BASH_REMATCH[1]} q=${BASH_REMATCH[2]}
      exists "$p" "$q" || die "F$n answers $p$q, which is not in $(basename "$(qfile "$p")")"
    fi
    if grep -qxF -- "$text" <<< "$seen_facts"; then
      die "F$n repeats an existing fact word for word: $text"
    fi
    seen_facts+=$text$'\n'
    rest=$text
    if [[ $line =~ \(replaces\ F[0-9]+\)$ ]]; then rest=${text%"${BASH_REMATCH[0]}"}; fi
    [[ $rest != *'(replaces'* ]] \
      || die "F$n: '(replaces Fn)' must end the line, once per fact, got: $line"
    if [[ $line =~ \(replaces\ F([0-9]+)\)$ ]]; then
      old=${BASH_REMATCH[1]}
      existing=$(fact_line "$old")
      [[ -n $existing ]] || die "F$n replaces F$old, which is not in facts.md"
      [[ $existing != *'~~'* ]] || die "F$old is already struck"
      replaces+=("$old:$n")
    fi
  done <<< "$facts"
fi

check_new() { # check_new <Q|G> <section> <input> <array name>
  local p=$1 sec=$2 input=$3 line n next
  local -n ids=$4
  next=$(( $(highest "^❓ \*\*$p[0-9]+\*\*" "$(qfile "$p")") + 1 ))
  while IFS= read -r line; do
    [[ $line =~ ^❓\ \*\*([A-Z])([0-9]+)\*\* ]] || continue
    [[ ${BASH_REMATCH[1]} == "$p" ]] || die "@$sec takes $p questions, got ${BASH_REMATCH[1]}${BASH_REMATCH[2]}"
    n=${BASH_REMATCH[2]}
    [[ $n -eq $next ]] || die "questions must continue from $p$next, got $p$n"
    grep -qx "ANSWER $p$n:" <<< "$input" || die "$p$n has no 'ANSWER $p$n:' line"
    ids+=("$n")
    next=$((n + 1))
  done <<< "$input"
  [[ ${#ids[@]} -gt 0 ]] || die "@$sec holds no '❓ **$p<n>**' question"
}
if [[ -n $questions ]]; then check_new Q questions "$questions" new_q; fi
if [[ -n $grill ]]; then check_new G grill "$grill" new_g; fi

while IFS= read -r line; do
  [[ -z ${line//[[:space:]]/} ]] && continue
  [[ $line =~ ^([QG])([0-9]+)\ .+ ]] || die "a @pm line must start with its question, like 'Q7 <question> [<rec>]', got: $line"
  p=${BASH_REMATCH[1]} q=${BASH_REMATCH[2]}
  exists "$p" "$q" || die "@pm names $p$q, which is not in $(basename "$(qfile "$p")")"
  ! logged "$pm_file" "$p" "$q" || die "$p$q is already waiting on PM"
done <<< "$pm"

while IFS= read -r line; do
  if [[ $line =~ ^[[:space:]]*[FQG][0-9]+ && ! $line =~ ^[FQG][0-9]+$ ]]; then
    die "an @oos fact or question is its number alone, like F15 or Q5, got: $line"
  fi
  if [[ $line =~ ^([QG])([0-9]+)$ ]]; then
    p=${BASH_REMATCH[1]} q=${BASH_REMATCH[2]}
    [[ -n $(question_line "$p" "$q") ]] || die "@oos names $p$q, which is not in $(basename "$(qfile "$p")")"
    ! logged "$oos_file" "$p" "$q" || die "$p$q is already out of scope"
    oos_qs+=("$p$q")
    continue
  fi
  [[ $line =~ ^F([0-9]+)$ ]] || continue
  n=${BASH_REMATCH[1]}
  existing=$(fact_line "$n")
  [[ -n $existing ]] || die "@oos names F$n, which is not in facts.md"
  [[ $existing != *'~~'* ]] || die "F$n is struck; it cannot go out of scope"
  [[ $existing != *'(out of scope)' ]] || die "F$n is already out of scope"
  oos_facts+=("$n")
done <<< "$oos"

# ── Write ─────────────────────────────────────────────────────────────────────
mkdir -p "$ticket_dir"
batch=""
oos_text=""

append_batch() { # append_batch <file> <content>
  if [[ -s $1 ]]; then printf '\n' >> "$1"; fi
  printf '### Batch %s\n\n%s\n' "$batch" "$2" >> "$1"
  touched+=("$1")
}

if [[ -n $facts || -n $questions || -n $grill ]]; then
  batch=$(( $(highest '^### Batch [0-9]+$' "$facts_file" "$questions_file" "$grill_file") + 1 ))
  if [[ -n $facts ]]; then append_batch "$facts_file" "$facts"; fi
  if [[ -n $questions ]]; then append_batch "$questions_file" "$questions"; fi
  if [[ -n $grill ]]; then append_batch "$grill_file" "$grill"; fi
fi

for pair in "${replaces[@]+"${replaces[@]}"}"; do
  old=${pair%%:*} new=${pair##*:}
  sed -i "s/^- \(\[[ xX]]\) \(\*\*F$old\*\* .*\)\$/- \1 ~~\2~~ replaced by F$new/" "$facts_file"
done

while IFS= read -r line; do
  [[ -z ${line//[[:space:]]/} ]] && continue
  printf '#%s %s\n' "$ticket" "$line" >> "$pm_file"
  touched+=("$pm_file")
done <<< "$pm"

while IFS= read -r line; do
  [[ -z ${line//[[:space:]]/} ]] && continue
  if [[ $line =~ ^F([0-9]+)$ ]]; then
    n=${BASH_REMATCH[1]}
    text=$(fact_line "$n" | sed -E "s/^- \[[ xX]] \*\*F$n\*\* //")
    sed -i "/^- \[[ xX]] \*\*F$n\*\* /s/\$/ (out of scope)/" "$facts_file"
    printf '#%s F%s %s\n' "$ticket" "$n" "$text" >> "$oos_file"
    touched+=("$facts_file")
  elif [[ $line =~ ^([QG])([0-9]+)$ ]]; then
    p=${BASH_REMATCH[1]} n=${BASH_REMATCH[2]}
    title=$(question_line "$p" "$n" | sed -E 's/^❓ \*\*[QG][0-9]+\*\* - //; s/^\*\*([^*]+)\*\*.*/\1/')
    printf '#%s %s%s %s\n' "$ticket" "$p" "$n" "$title" >> "$oos_file"
  else
    printf '#%s %s\n' "$ticket" "$line" >> "$oos_file"
    oos_text=1
  fi
  touched+=("$oos_file")
done <<< "$oos"
if [[ ${#replaces[@]} -gt 0 ]]; then touched+=("$facts_file"); fi

# ── Report and commit ─────────────────────────────────────────────────────────
span() { # span <prefix> <numbers...>
  local p=$1; shift
  [[ $# -eq 0 ]] && return 0
  if [[ $# -eq 1 ]]; then echo "$p$1"; else echo "$p$1–$p${!#}"; fi
}
parts=()
x=$(span F "${new_facts[@]+"${new_facts[@]}"}"); if [[ -n $x ]]; then parts+=("$x"); fi
x=$(span Q "${new_q[@]+"${new_q[@]}"}"); if [[ -n $x ]]; then parts+=("$x"); fi
x=$(span G "${new_g[@]+"${new_g[@]}"}"); if [[ -n $x ]]; then parts+=("$x"); fi
summary=""
if [[ -n $batch ]]; then summary="Batch $batch: $(join_comma "${parts[@]}") appended."; fi
for pair in "${replaces[@]+"${replaces[@]}"}"; do summary+=" Struck F${pair%%:*}."; done
for n in "${oos_facts[@]+"${oos_facts[@]}"}"; do summary+=" F$n out of scope."; done
for x in "${oos_qs[@]+"${oos_qs[@]}"}"; do summary+=" $x out of scope."; done
if [[ -n ${pm//[[:space:]]/} ]]; then summary+=" pm-questions.md appended."; fi
if [[ -n $oos_text ]]; then summary+=" out-of-scope.md appended."; fi
summary=${summary# }
written=$summary
status=$(status_line)
if [[ -n $status ]]; then summary+=" $status"; fi
echo "$summary"
pending
commit "#$ticket $written"
