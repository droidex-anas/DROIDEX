# Agent context evaluation harness

`preregistered.json` is the immutable evaluation protocol recorded before any
replicate launched. The probe tests are held out of every evaluation branch and
are copied into result worktrees only after agents finish.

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

After an agent pushes its result branch, run probes from the repository root:

```sh
evals/agent-context/run-probes.sh eval/agent-context-full integration/agent-context-eval-full-1 /tmp/agent-context-grade/full-1
evals/agent-context/run-probes.sh eval/agent-context-domain integration/agent-context-eval-domain-1 /tmp/agent-context-grade/domain-1
evals/agent-context/run-probes.sh eval/agent-context-minimal integration/agent-context-eval-minimal-1 /tmp/agent-context-grade/minimal-1
```

Substitute the matching condition base and replicate number. `probe-result.json`
is the automated correctness artifact; `solution.diff` and `diffstat.txt` are
inputs to blinded judging. Strip condition/result branch names, commit SHAs,
agent names, and self-reports before judging. Score with the rubric and prune
rule in `preregistered.json`.

This evaluation is not a product test suite. Do not wire these probes into the
normal test commands while replicates are running.
