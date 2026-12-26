# Agent context evaluation harness

`preregistered.json` is the immutable evaluation protocol recorded before any
replicate launched; `results.json` records the finished replicates.

## Local runner kit

The nine prompt files in `prompts/` are ready to hand to fresh, isolated agents.
Each prompt names exactly one condition branch and one result branch. Use a new
agent/session for every file; do not reuse an agent across conditions or
replicates. The prompts forbid git history, other branches, remotes, PRs, and
prior commits because those break the controlled comparison. To preserve blind
judging, evaluation commits use the operator's configured Git identity without
model or condition identifiers in commit metadata.

Expected result branches:

- `integration/agent-context-eval-full-1` through `-3`
- `integration/agent-context-eval-domain-1` through `-3`
- `integration/agent-context-eval-minimal-1` through `-3`
