#!/bin/sh
# Installs the harness into T3 Code's folders.
#   - the workflow file is replaced (replaced files go to ~/.t3/backups/install-<timestamp>/, keeping the 5 newest;
#     an old version with unfinished runs stays beside the new one as harness-v<N>.ts until those runs end)
#   - model profiles, harness presets and prompts are copied where you have none. One that differs from this repo's version is
#     kept and listed; UPDATE=1 replaces those too, backing up old copies into ~/.t3/backups/install-<timestamp>/
#   - the skill and the `t3-harness-console` command are linked, so `git pull` updates them
#   - when Tailscale is available (and NO_TAILSCALE!=1), exposes the Console on HTTPS via `tailscale serve`
set -eu
REPO=$(cd "$(dirname "$0")" && pwd)
T3_HOME="${T3CODE_HOME:-$HOME/.t3}"
HARNESS_HOME="$T3_HOME/harness"
BIN_DIR="${BIN_DIR:-$HOME/.local/bin}"
CONSOLE_PORT="${HARNESS_CONSOLE_PORT:-4317}"
STAMP=$(date +%Y%m%d-%H%M%S)
BACKUP_DIR="$T3_HOME/backups/install-$STAMP"
backed_up=0
backup_file() {
  mkdir -p "$BACKUP_DIR"
  local rel="${1#$T3_HOME/}"
  mkdir -p "$BACKUP_DIR/$(dirname "$rel")"
  cp "$1" "$BACKUP_DIR/$rel"
  backed_up=1
}
if [ -d "$HOME/.agents/skills" ]; then SKILLS="$HOME/.agents/skills"; else SKILLS="$HOME/.claude/skills"; fi

mkdir -p "$T3_HOME/workflows" "$HARNESS_HOME/models" "$HARNESS_HOME/harnesses" "$HARNESS_HOME/prompts" "$BIN_DIR" "$SKILLS"

target="$T3_HOME/workflows/harness.ts"
# T3 Code rejects a workflow file that drops a version with unfinished runs, and keeps running the old file.
# So while harness runs are unfinished, the installed version stays beside the new one as harness-v<N>.ts:
# those runs finish on it and new runs get the newest. A later install removes it once no run is open.
version_of() { sed -n 's/^ *version: *\([0-9][0-9]*\),.*/\1/p' "$1" | head -1; }
# One reading of the run list, so a run that changes state between calls is not missed. When the list cannot
# be read (no t3 command, server not running), the state is unknown and no existing workflow file is touched.
open_runs=unknown
if command -v t3 >/dev/null 2>&1 && runs=$(t3 workflow list 2>/dev/null); then
  open_runs=$(printf '%s\n' "$runs" | grep -cE '^[^ ]+ +(running|waiting|paused) +harness +' || true)
fi
if [ "$open_runs" = "0" ]; then
  for old in "$T3_HOME/workflows"/harness-v[0-9]*.ts; do
    [ -e "$old" ] && rm "$old" && echo "removed    $old (its runs are finished)"
  done
fi
if [ -f "$target" ] && ! cmp -s "$target" "$REPO/workflow/harness.ts"; then
  if [ "$open_runs" = "unknown" ]; then
    echo "stopped    Could not read the run list (is T3 Code running, and is the t3 command installed?), so the installed workflow was left as it is."
    exit 1
  elif [ "$open_runs" -gt 0 ]; then
    old_version=$(version_of "$target"); new_version=$(version_of "$REPO/workflow/harness.ts")
    if [ -z "$old_version" ] || [ "$old_version" = "$new_version" ]; then
      echo "stopped    $open_runs harness run(s) are unfinished on version ${old_version:-?}, and the new file has the same version number. Finish or cancel them first (t3 workflow list)."
      exit 1
    fi
    mv "$target" "$T3_HOME/workflows/harness-v$old_version.ts"
    echo "kept       version $old_version as harness-v$old_version.ts for $open_runs unfinished run(s)"
  else
    backup_file "$target"
  fi
fi
cp "$REPO/workflow/harness.ts" "$target"
echo "workflow   $target"

differs=0
for kind in models harnesses prompts; do
  for f in "$REPO/harness/$kind"/*.*; do
    dest="$HARNESS_HOME/$kind/$(basename "$f")"
    if [ ! -e "$dest" ]; then cp "$f" "$dest"; echo "added      $dest"
    elif cmp -s "$f" "$dest"; then :
    elif [ "${UPDATE:-0}" = "1" ]; then backup_file "$dest"; cp "$f" "$dest"; echo "updated    $dest"
    else echo "differs    $dest (yours is kept; UPDATE=1 ./install.sh replaces it and keeps a backup)"; differs=1
    fi
  done
done

dest="$HARNESS_HOME/worktree-setup.sh"
if [ -e "$dest" ]; then echo "kept       $dest"; else cp "$REPO/harness/worktree-setup.sh" "$dest"; chmod +x "$dest"; echo "added      $dest"; fi

# Stand-in models for usage limits: copied where you have none, like the profiles above.
dest="$HARNESS_HOME/fallbacks.json"
if [ ! -e "$dest" ]; then cp "$REPO/harness/fallbacks.json" "$dest"; echo "added      $dest"
elif cmp -s "$REPO/harness/fallbacks.json" "$dest"; then :
elif [ "${UPDATE:-0}" = "1" ]; then backup_file "$dest"; cp "$REPO/harness/fallbacks.json" "$dest"; echo "updated    $dest"
else echo "differs    $dest (yours is kept; UPDATE=1 ./install.sh replaces it and keeps a backup)"; differs=1
fi

# Keep only the 5 newest install backup directories.
if [ "$backed_up" = "1" ]; then
  echo "backup     $BACKUP_DIR"
  ls -1dt "$T3_HOME/backups"/install-* 2>/dev/null | tail -n +6 | while IFS= read -r old; do rm -rf "$old"; done
fi

# The helpers the harness and the limit watchdog share. T3 Code loads an imported module once per path, so the
# installed workflows import each helper with ?h=<hash of the helpers>: a changed helper is a new path and loads
# on the next reload, with no T3 Code restart. Workflows already loaded keep the helpers they started with.
mkdir -p "$T3_HOME/workflows/lib"
HELPERS="model-limits t3-cli findings run-report owner-away guards"
for h in $HELPERS; do cp "$REPO/workflow/lib/$h.mjs" "$T3_HOME/workflows/lib/"; done
echo "helpers    $T3_HOME/workflows/lib/ ($HELPERS)"
# The watchdog has no unfinished-run problem: each tick is a short run, so the file is simply replaced.
cp "$REPO/workflow/limit-watchdog.ts" "$T3_HOME/workflows/limit-watchdog.ts"
echo "workflow   $T3_HOME/workflows/limit-watchdog.ts (every 5 minutes)"
helpers_hash=$(for h in $HELPERS; do cat "$REPO/workflow/lib/$h.mjs"; done | shasum | cut -c1-10)
for f in "$target" "$T3_HOME/workflows/limit-watchdog.ts" "$T3_HOME/workflows/lib/t3-cli.mjs"; do
  sed -i '' -E "s#(\"\./(lib/)?(model-limits|t3-cli|findings|run-report|owner-away|guards)\.mjs)(\?h=[0-9a-f]+)?\"#\1?h=$helpers_hash\"#g" "$f"
done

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

CONSOLE_URL=""
if [ "${NO_TAILSCALE:-0}" != "1" ] && command -v tailscale >/dev/null 2>&1; then
  TS_DNS=$(tailscale status --json 2>/dev/null | node -e 'try{const j=JSON.parse(require("fs").readFileSync(0,"utf8"));const d=(j?.Self?.DNSName||"").replace(/\.$/,"");if(d)console.log(d);}catch{}' || true)
  if [ -n "$TS_DNS" ]; then
    if tailscale serve --bg --https="$CONSOLE_PORT" "http://127.0.0.1:$CONSOLE_PORT" >/dev/null 2>&1; then
      CONSOLE_URL="https://$TS_DNS:$CONSOLE_PORT"
      printf '%s\n' "$CONSOLE_URL" > "$HARNESS_HOME/console-url"
      echo "tailscale  $CONSOLE_URL"
    else
      rm -f "$HARNESS_HOME/console-url"
      echo "note: tailscale serve failed for port $CONSOLE_PORT"
    fi
  else
    rm -f "$HARNESS_HOME/console-url"
  fi
else
  rm -f "$HARNESS_HOME/console-url"
fi

# ---- Harness Console as a login service (macOS) ----
# Keeps the Console running across sleep, logout and crashes, so open Plannotator reviews come back (C1).
# Idempotent: the plist is rewritten and the service reloaded on every install. NO_LAUNCHD=1 skips it.
# The service logs to $HARNESS_HOME/console.log without the token; `t3-harness-console` prints the sign-in link.
if [ "$(uname)" = "Darwin" ] && [ "${NO_LAUNCHD:-0}" != "1" ]; then
  LABEL="com.pragnyalabs.t3-harness-console"
  PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
  NODE_BIN=$(command -v node || true)
  if [ -z "$NODE_BIN" ]; then
    echo "note: node was not found, so the Console service was not installed. Start it by hand: t3-harness-console"
  else
    mkdir -p "$HOME/Library/LaunchAgents"
    # launchd starts with a bare PATH: give it the folders of t3, plannotator, Homebrew and this node.
    SERVICE_PATH="$BIN_DIR:$HOME/.local/bin:/opt/homebrew/bin:$(dirname "$NODE_BIN"):/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
    URL_XML=""
    if [ -n "$CONSOLE_URL" ]; then
      URL_XML="    <key>HARNESS_CONSOLE_URL</key><string>$CONSOLE_URL</string>"
    fi
    cat > "$PLIST" <<PLIST_EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array><string>$NODE_BIN</string><string>$REPO/bin/t3-harness-console</string></array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key><string>$SERVICE_PATH</string>
    <key>HARNESS_CONSOLE_SERVICE</key><string>1</string>
    <key>HARNESS_CONSOLE_PORT</key><string>$CONSOLE_PORT</string>
    <key>T3CODE_HOME</key><string>$T3_HOME</string>
$URL_XML
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>Umask</key><integer>63</integer>
  <key>StandardOutPath</key><string>$HARNESS_HOME/console.log</string>
  <key>StandardErrorPath</key><string>$HARNESS_HOME/console.log</string>
</dict>
</plist>
PLIST_EOF
    launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
    # bootout returns before the old service is fully gone; one retry covers that.
    if launchctl bootstrap "gui/$(id -u)" "$PLIST" 2>/dev/null || { sleep 2; launchctl bootstrap "gui/$(id -u)" "$PLIST"; }; then echo "service    $PLIST (Console log: $HARNESS_HOME/console.log)"
    else echo "note: launchctl could not load $PLIST; start the Console by hand: t3-harness-console"; fi
  fi
fi
