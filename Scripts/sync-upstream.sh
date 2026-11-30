#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"

BUILD_ROOT="${CODEXBAR_BUILD_ROOT:-/Volumes/Space/CodexBar-build}"
CACHE_ROOT="${CODEXBAR_CACHE_ROOT:-/Volumes/Space/CodexBar-caches}"
UPSTREAM_REMOTE="${UPSTREAM_REMOTE:-upstream}"
UPSTREAM_BRANCH="${UPSTREAM_BRANCH:-main}"
DRY_RUN=0

for arg in "$@"; do
  case "$arg" in
    --dry-run) DRY_RUN=1 ;;
    *) echo "Unknown argument: $arg" >&2; exit 2 ;;
  esac
done

export SWIFTPM_CACHE_PATH="$CACHE_ROOT/swiftpm"
export CLANG_MODULE_CACHE_PATH="$CACHE_ROOT/clang"
export npm_config_cache="$CACHE_ROOT/npm"

if [ -n "$(git status --porcelain)" ]; then
  echo "Working tree is not clean. Commit or stash changes before syncing." >&2
  exit 1
fi

CURRENT_BRANCH="$(git rev-parse --abbrev-ref HEAD)"
echo "Fetching $UPSTREAM_REMOTE/$UPSTREAM_BRANCH..."
git fetch "$UPSTREAM_REMOTE" "$UPSTREAM_BRANCH"

BEHIND_COUNT="$(git rev-list --count "HEAD..$UPSTREAM_REMOTE/$UPSTREAM_BRANCH")"
echo "Branch $CURRENT_BRANCH is behind $UPSTREAM_REMOTE/$UPSTREAM_BRANCH by $BEHIND_COUNT commit(s)."

if [ "$DRY_RUN" -eq 1 ]; then
  if [ "$BEHIND_COUNT" -gt 0 ]; then
    git log -n 20 --oneline "HEAD..$UPSTREAM_REMOTE/$UPSTREAM_BRANCH"
  fi
  echo "Dry run complete."
  exit 0
fi

if [ "$BEHIND_COUNT" -eq 0 ]; then
  echo "Already up to date."
  exit 0
fi

git merge --no-edit "$UPSTREAM_REMOTE/$UPSTREAM_BRANCH"
echo "Merged $UPSTREAM_REMOTE/$UPSTREAM_BRANCH into $CURRENT_BRANCH."
echo "Running verification build in $BUILD_ROOT..."
swift build --scratch-path "$BUILD_ROOT"
echo "Sync complete."
