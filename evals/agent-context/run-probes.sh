#!/bin/sh
set -u

if [ "$#" -ne 3 ]; then
  echo "usage: $0 <base-ref> <result-ref> <output-directory>" >&2
  exit 2
fi

BASE=$1
BRANCH=$2
OUT=$3
REPO=$(pwd)
WORKTREE=$(mktemp -d "${TMPDIR:-/tmp}/droidex-agent-context-grade.XXXXXX")
mkdir -p "$OUT"
cleanup() {
  /usr/bin/git worktree remove --force "$WORKTREE" >/dev/null 2>&1 || rm -rf "$WORKTREE"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

FETCH_OK=0
if /usr/bin/git fetch origin "$BASE" "$BRANCH" >/dev/null 2>&1; then
  FETCH_OK=1
else
  echo "warning: git fetch origin $BASE $BRANCH failed; falling back to local refs" >&2
fi

resolve_ref() {
  if [ "$FETCH_OK" -eq 1 ] && /usr/bin/git rev-parse --verify --quiet "origin/$1^{commit}" >/dev/null 2>&1; then
    printf 'origin/%s\n' "$1"
  elif /usr/bin/git rev-parse --verify --quiet "$1^{commit}" >/dev/null 2>&1; then
    printf '%s\n' "$1"
  elif /usr/bin/git rev-parse --verify --quiet "origin/$1^{commit}" >/dev/null 2>&1; then
    printf 'origin/%s\n' "$1"
  else
    return 1
  fi
}

BASE_REF=$(resolve_ref "$BASE") || exit 3
BRANCH_REF=$(resolve_ref "$BRANCH") || exit 3

/usr/bin/git worktree add --detach "$WORKTREE" "$BRANCH_REF" >"$OUT/worktree.log" 2>&1 || exit 3
ln -s "$REPO/node_modules" "$WORKTREE/node_modules"
if ! cp -Rc "$REPO/sidecar/node_modules" "$WORKTREE/sidecar/node_modules" >/dev/null 2>&1; then
  ln -s "$REPO/sidecar/node_modules" "$WORKTREE/sidecar/node_modules"
fi
mkdir -p "$WORKTREE/evals/agent-context"
rm -rf "$WORKTREE/evals/agent-context/probes"
cp -R "$REPO/evals/agent-context/probes" "$WORKTREE/evals/agent-context/probes"

(
  cd "$WORKTREE" || exit 4
  node --import tsx --test \
    evals/agent-context/probes/streamingMarkdown.probe.test.ts \
    evals/agent-context/probes/sessionListFilter.probe.test.ts
) >"$OUT/probes.log" 2>&1
PROBE_EXIT=$?

/usr/bin/git diff --binary "$BASE_REF...$BRANCH_REF" >"$OUT/solution.diff"
/usr/bin/git diff --stat "$BASE_REF...$BRANCH_REF" >"$OUT/diffstat.txt"
printf '{"probeExit":%s}\n' "$PROBE_EXIT" >"$OUT/probe-result.json"
exit "$PROBE_EXIT"
