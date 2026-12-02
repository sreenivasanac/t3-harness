#!/bin/sh
# Prepares a new T3 Code worktree: installs dependencies wherever a lockfile sits (up to 3 levels deep),
# with that folder's own package manager. T3 Code runs it through the "Setup worktree" action,
# before the agent starts.
# It copies no ignored files, so a worktree gets no .env from here.
cd "${T3CODE_WORKTREE_PATH:-$PWD}" || exit 1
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
# A failed install must not stop the thread from starting.
exit 0
