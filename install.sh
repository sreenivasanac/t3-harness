#!/bin/sh
# Installs the harness into T3 Code's folders.
#   - the workflow file is replaced (the old one is kept beside it as harness.ts.bak-<date> if it differs)
#   - harness presets and prompts are copied where you have none. One that differs from this repo's version is
#     kept and listed; UPDATE=1 replaces those too, keeping each old file beside it as <file>.bak-<date>
#   - the skill and the `t3-harness-console` command are linked, so `git pull` updates them
set -eu
REPO=$(cd "$(dirname "$0")" && pwd)
T3_HOME="${T3CODE_HOME:-$HOME/.t3}"
HARNESS_HOME="$T3_HOME/harness"
BIN_DIR="${BIN_DIR:-$HOME/.local/bin}"
if [ -d "$HOME/.agents/skills" ]; then SKILLS="$HOME/.agents/skills"; else SKILLS="$HOME/.claude/skills"; fi

mkdir -p "$T3_HOME/workflows" "$HARNESS_HOME/harnesses" "$HARNESS_HOME/prompts" "$BIN_DIR" "$SKILLS"

target="$T3_HOME/workflows/harness.ts"
# A run resumes with the workflow version it started on, and this file defines only the newest one.
# So the workflow is not replaced while harness runs are unfinished, unless FORCE=1.
if [ -f "$target" ] && ! cmp -s "$target" "$REPO/workflow/harness.ts" && [ "${FORCE:-0}" != "1" ] && command -v t3 >/dev/null 2>&1; then
  open_runs=0
  for status in running waiting paused; do
    n=$(t3 workflow list --status "$status" 2>/dev/null | grep -c '  harness  ' || true)
    open_runs=$((open_runs + n))
  done
  if [ "$open_runs" -gt 0 ]; then
    echo "stopped    $open_runs harness run(s) are unfinished. Finish or cancel them (t3 workflow list), or run: FORCE=1 ./install.sh"
    exit 1
  fi
fi
if [ -f "$target" ] && ! cmp -s "$target" "$REPO/workflow/harness.ts"; then
  cp "$target" "$target.bak-$(date +%Y%m%d-%H%M%S)"
fi
cp "$REPO/workflow/harness.ts" "$target"
echo "workflow   $target"

differs=0
for kind in harnesses prompts; do
  for f in "$REPO/harness/$kind"/*.*; do
    dest="$HARNESS_HOME/$kind/$(basename "$f")"
    if [ ! -e "$dest" ]; then cp "$f" "$dest"; echo "added      $dest"
    elif cmp -s "$f" "$dest"; then :
    elif [ "${UPDATE:-0}" = "1" ]; then cp "$dest" "$dest.bak-$(date +%Y%m%d-%H%M%S)"; cp "$f" "$dest"; echo "updated    $dest"
    else echo "differs    $dest (yours is kept; UPDATE=1 ./install.sh replaces it and keeps a backup)"; differs=1
    fi
  done
done

dest="$HARNESS_HOME/worktree-setup.sh"
if [ -e "$dest" ]; then echo "kept       $dest"; else cp "$REPO/harness/worktree-setup.sh" "$dest"; chmod +x "$dest"; echo "added      $dest"; fi

if [ -e "$SKILLS/t3-harness" ] && [ ! -L "$SKILLS/t3-harness" ]; then
  echo "kept       $SKILLS/t3-harness (a folder of yours, not replaced)"
else
  ln -sfn "$REPO/skill/t3-harness" "$SKILLS/t3-harness"; echo "skill      $SKILLS/t3-harness"
fi
ln -sfn "$REPO/bin/t3-harness-console" "$BIN_DIR/t3-harness-console"
echo "command    $BIN_DIR/t3-harness-console"

command -v t3 >/dev/null 2>&1 || echo "note: the t3 command was not found; install T3 Code's CLI (T3 Code > Settings, or 't3 install')."
command -v plannotator >/dev/null 2>&1 || echo "note: plannotator was not found; inline plan and mockup reviews need it (https://github.com/backnotprop/plannotator). Everything else works without it."
[ "$differs" = "1" ] && echo "note: a new version of the workflow may need the newer prompts and presets listed as 'differs' above."
echo "Done. Run: t3-harness-console"
