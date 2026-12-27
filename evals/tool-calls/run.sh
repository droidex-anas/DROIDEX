#!/bin/sh
# Usage: evals/tool-calls/run.sh [case]   (EVAL_MODEL=haiku EVAL_RUNS=4)
cd "$(dirname "$0")/../../sidecar" || exit 1
EVAL_CASE="$1" exec node --import tsx --import ./src/testing/isolatedTestEnv.ts \
  --test --test-reporter=spec ../evals/tool-calls/run.eval.ts
