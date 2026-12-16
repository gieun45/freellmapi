#!/usr/bin/env bash
# Install the Trader skill pack into Claude Code (~/.claude/skills) and
# build one zip per skill in dist/ for uploading to claude.ai (Settings > Capabilities > Skills).
set -euo pipefail
cd "$(dirname "$0")"
DEST="${CLAUDE_SKILLS_DIR:-$HOME/.claude/skills}"
mkdir -p "$DEST" dist
for skill in skills/*/; do
  name=$(basename "$skill")
  build="build/$name"
  rm -rf "$build" && mkdir -p "$build/scripts"
  cp "$skill/SKILL.md" "$build/"
  cp scripts/*.py "$build/scripts/"
  mkdir -p "$build/dashboard" && cp dashboard/index.html "$build/dashboard/"
  rm -rf "$DEST/$name" && cp -r "$build" "$DEST/$name"
  (cd build && rm -f "../dist/$name.zip" && zip -qr "../dist/$name.zip" "$name")
  echo "installed $name"
done
rm -rf build
echo
echo "Skills installed to $DEST and zipped in dist/."
echo "Next: pip install -r requirements.txt   (or try everything offline with --demo)"
