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
check "$repo/skills/fact-prep/prep.sh"  "$skills/fact-prep/prep.sh"
check "$repo/skills/grilling/SKILL.md"  "$skills/grilling/SKILL.md"
if [[ $drift -eq 1 ]]; then
  echo
  echo "The installed skills don't match this repo. Copy skills/fact-prep/ and"
  echo "skills/grilling/ into $skills the way you manage skills. A file that"
  echo "differs only in line endings still counts: prep.sh must stay LF."
fi
