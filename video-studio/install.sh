#!/usr/bin/env bash
# Blockreel Studio installer: puts the studio in ~/.blockreel and the /blockreel skill in ~/.claude/skills.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
HOME_DIR="${BLOCKREEL_HOME:-$HOME/.blockreel}"
APP="$HOME_DIR/app"
SKILLS_DIR="${CLAUDE_SKILLS_DIR:-$HOME/.claude/skills}"

say() { printf '\033[1;38;5;209m▸\033[0m %s\n' "$*"; }
need() { command -v "$1" >/dev/null 2>&1 || { echo "Missing $1. $2" >&2; exit 1; }; }

need python3 "Install Python 3.10+."
need node "Install Node.js 18+ (https://nodejs.org)."
need npm "Install Node.js 18+ (it ships npm)."
need ffmpeg "Install ffmpeg (macOS: brew install ffmpeg, Ubuntu: sudo apt install ffmpeg, Windows: winget install ffmpeg)."
python3 -c 'import sys; sys.exit(0 if sys.version_info >= (3, 10) else 1)' || { echo "Python 3.10+ is required." >&2; exit 1; }

say "Copying the studio to $APP"
mkdir -p "$APP"
rm -rf "$APP/studio"
cp -R "$HERE/studio" "$APP/studio"
cp "$HERE/requirements.txt" "$APP/"

say "Python packages (virtual env in $HOME_DIR/venv)"
python3 -m venv "$HOME_DIR/venv"
"$HOME_DIR/venv/bin/pip" install -q --upgrade pip
"$HOME_DIR/venv/bin/pip" install -q -r "$APP/requirements.txt"

say "Headless browser for rendering (Playwright + Chromium)"
( cd "$APP" && [ -f package.json ] || echo '{"name":"blockreel-app","private":true}' > package.json )
( cd "$APP" && npm install -s playwright@1 >/dev/null && npx -y playwright install chromium >/dev/null )

say "Voice and timing models (about 370 MB, once)"
"$HOME_DIR/venv/bin/python" "$APP/studio/studio.py" setup

mkdir -p "$HOME_DIR/bin"
cat > "$HOME_DIR/bin/blockreel" <<SH
#!/usr/bin/env bash
exec "$HOME_DIR/venv/bin/python" "$APP/studio/studio.py" "\$@"
SH
chmod +x "$HOME_DIR/bin/blockreel"

say "Installing the /blockreel skill into $SKILLS_DIR"
mkdir -p "$SKILLS_DIR/blockreel"
sed "s#{{BLOCKREEL}}#$HOME_DIR/bin/blockreel#g" "$HERE/skills/blockreel/SKILL.md" > "$SKILLS_DIR/blockreel/SKILL.md"

"$HOME_DIR/bin/blockreel" doctor || true
say "Done. In Claude Code, type /blockreel  (or run: $HOME_DIR/bin/blockreel serve --open)"
