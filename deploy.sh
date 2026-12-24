#!/usr/bin/env bash
# deploy.sh: package and install the VS Code extension, then check that the
# installed skills match this repo. It never copies the skills; put them in
# your skills folder however you manage skills (see README.md).
#
#   bash deploy.sh
#
# Needs node (for npx) and VS Code's `code` command on PATH. Set
# CLAUDE_SKILLS_DIR if your skills don't live in ~/.claude/skills.
set -euo pipefail

repo=$(cd "$(dirname "$0")" && pwd)
skills=${CLAUDE_SKILLS_DIR:-$HOME/.claude/skills}

# ── Extension ─────────────────────────────────────────────────────────────────
cd "$repo/extension"
rm -f fact-prep.vsix
npx --yes @vscode/vsce package --no-dependencies --allow-missing-repository --skip-license -o fact-prep.vsix
code --install-extension fact-prep.vsix --force
rm -f fact-prep.vsix
echo "Extension installed. Reload open VS Code windows to pick it up."
echo

# ── Skills ────────────────────────────────────────────────────────────────────
drift=0
check() { # check <repo file> <installed file>
  if [[ ! -f $2 ]]; then
    echo "missing  $2"; drift=1
  elif ! cmp -s "$1" "$2"; then
    echo "differs  $2"; drift=1
  else
    echo "ok       $2"
  fi
}
check "$repo/skills/fact-prep/SKILL.md" "$skills/fact-prep/SKILL.md"
check "$repo/skills/fact-prep/prep.js"  "$skills/fact-prep/prep.js"
check "$repo/skills/fact-prep/prep-run.js" "$skills/fact-prep/prep-run.js"
check "$repo/skills/grilling/SKILL.md"  "$skills/grilling/SKILL.md"
check "$repo/skills/verify/SKILL.md"    "$skills/verify/SKILL.md"
# Left over from the bash version, which prep.js replaced.
if [[ -e $skills/fact-prep/prep.sh ]]; then
  echo "stale    $skills/fact-prep/prep.sh (replaced by prep.js; delete it)"; drift=1
fi
settings=${CLAUDE_SETTINGS:-$HOME/.claude/settings.json}
if [[ -f $settings ]] && grep -q 'fact-prep/prep\.sh' "$settings"; then
  echo "stale    $settings allows prep.sh; allow this instead:"
  echo '         "Bash(node ~/.claude/skills/fact-prep/prep.js:*)"'
  drift=1
fi
if [[ $drift -eq 1 ]]; then
  echo
  echo "The installed skills don't match this repo. Copy skills/fact-prep/,"
  echo "skills/grilling/ and skills/verify/ into $skills the way you manage"
  echo "skills. A file that differs only in line endings still counts: the"
  echo "scripts must stay LF."
fi
