#!/bin/sh
# Prepares a new T3 Code worktree so it can run on its own. T3 Code runs it through the
# "Setup worktree" action, before the agent starts.
#   1. Copies the files git ignores from the main checkout: .env files, local config, keys.
#      Dependency, build and cache folders are skipped, and so is anything over MAX_KB.
#   2. Installs dependencies wherever a lockfile sits (up to 3 levels deep), with that folder's
#      own package manager.
# The copied files can hold secrets. They stay on this machine inside the worktree, git ignores
# them there too, and agents working in the worktree can read them. Set COPY_IGNORED=0 to skip step 1.
ROOT="${T3CODE_PROJECT_ROOT:-}"
cd "${T3CODE_WORKTREE_PATH:-$PWD}" || exit 1

MAX_KB=5120
# Folder and file names never copied, wherever they sit in the path.
SKIP='node_modules|\.venv|venv|dist|build|out|\.next|\.nuxt|target|\.gradle|Pods|DerivedData|__pycache__|\.pytest_cache|\.mypy_cache|\.ruff_cache|\.turbo|\.cache|coverage|\.git|\.t3|\.playwright-mcp|\.DS_Store|[^/]*\.egg-info'

if [ "${COPY_IGNORED:-1}" != "0" ] && [ -n "$ROOT" ] && [ -d "$ROOT" ] && [ "$(cd "$ROOT" && pwd -P)" != "$(pwd -P)" ]; then
  git -C "$ROOT" -c core.quotePath=false ls-files --others --ignored --exclude-standard --directory |
  while IFS= read -r rel; do
    rel=${rel%/}
    [ -n "$rel" ] || continue
    printf '/%s/\n' "$rel" | grep -Eq "/($SKIP)/" && continue
    [ -e "$rel" ] && continue # never overwrite what the branch already has
    # Copy only what this worktree ignores too. A file its branch does not ignore would show up
    # as a new file here, and a secret could then be committed by mistake.
    probe=$rel; [ -d "$ROOT/$rel" ] && probe="$rel/" # folder rules such as "data/" only match with the slash
    git check-ignore -q "$probe" || { echo "setup: skipped $rel (this branch does not ignore it)"; continue; }
    kb=$(du -sk "$ROOT/$rel" 2>/dev/null | cut -f1)
    if [ "${kb:-0}" -gt "$MAX_KB" ]; then echo "setup: skipped $rel (${kb} KB, over the limit)"; continue; fi
    if mkdir -p "$(dirname "$rel")" && cp -Rp "$ROOT/$rel" "$rel"; then echo "setup: copied $rel"; else echo "setup: could not copy $rel" >&2; fi
  done
fi

find . -maxdepth 3 \( -name node_modules -o -name .git -o -name .venv -o -name dist -o -name build \) -prune -o \
  \( -name pnpm-lock.yaml -o -name package-lock.json -o -name yarn.lock -o -name bun.lock -o -name uv.lock \) -print |
while read -r lock; do
  dir=$(dirname "$lock")
  echo "setup: $lock"
  case "$(basename "$lock")" in
    pnpm-lock.yaml) (cd "$dir" && pnpm install --frozen-lockfile) ;;
    package-lock.json) [ -f "$dir/pnpm-lock.yaml" ] || (cd "$dir" && npm ci) ;;
    yarn.lock) (cd "$dir" && yarn install --frozen-lockfile) ;;
    bun.lock) (cd "$dir" && bun install --frozen-lockfile) ;;
    uv.lock) (cd "$dir" && uv sync) ;;
  esac || echo "setup: install failed in $dir (the agent can retry it)" >&2
done
# A failed copy or install must not stop the thread from starting.
exit 0
