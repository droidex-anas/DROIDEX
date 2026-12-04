#!/bin/sh
set -u

if [ "$#" -ne 3 ]; then
  echo "usage: $0 <base-branch> <result-branch> <output-directory>" >&2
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
trap cleanup EXIT INT TERM

/usr/bin/git fetch origin "$BASE" "$BRANCH" >/dev/null 2>&1 || true
/usr/bin/git worktree add --detach "$WORKTREE" "origin/$BRANCH" >"$OUT/worktree.log" 2>&1 || exit 3
ln -s "$REPO/node_modules" "$WORKTREE/node_modules"
ln -s "$REPO/sidecar/node_modules" "$WORKTREE/sidecar/node_modules"
mkdir -p "$WORKTREE/evals/agent-context"
cp -R "$REPO/evals/agent-context/probes" "$WORKTREE/evals/agent-context/probes"

(
  cd "$WORKTREE" || exit 4
  node --import tsx --test \
    evals/agent-context/probes/streamingMarkdown.probe.test.ts \
    evals/agent-context/probes/sessionListFilter.probe.test.ts
) >"$OUT/probes.log" 2>&1
PROBE_EXIT=$?

/usr/bin/git diff --binary "origin/$BASE...origin/$BRANCH" >"$OUT/solution.diff"
/usr/bin/git diff --stat "origin/$BASE...origin/$BRANCH" >"$OUT/diffstat.txt"
printf '{"probeExit":%s}\n' "$PROBE_EXIT" >"$OUT/probe-result.json"
exit "$PROBE_EXIT"
