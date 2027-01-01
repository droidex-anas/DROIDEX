# Tool-call evals

Agents lose turns when a DROIDEX tool refuses a call and the refusal does not
say how to put it right. Each case here rebuilds one such failure and runs
Claude Code against the app's real tool server, then counts calls, refusals and
finished jobs.

```sh
evals/tool-calls/run.sh            # every case, four runs each, on Haiku
evals/tool-calls/run.sh wake       # cases whose name contains "wake"
EVAL_MODEL=sonnet EVAL_RUNS=2 EVAL_SHOW=1 evals/tool-calls/run.sh
```

It uses your own Claude Code sign-in and spends real tokens, so it is not part
of the tests or CI. The whole set takes about a minute.

- To change what a tool says, edit the tool in `sidecar/src` and run again:
  nothing is mocked but the compiler, the window and the workers.
- To add a case, set the stage in `cases.ts`, write the prompt that led to the
  failure, and say when the job is done. Check that it fails before you fix it.

## Results on Haiku 5.5, five runs each

| Case | Before | After |
| --- | --- | --- |
| Another frame's revision | 0/5 done | 5/5 done |
| Finish a task | 1.3 refused | 0 refused |
| Wake up later | 1.0 refused | 0 refused |
| No window to capture | 1.6 refused | 1.0 refused |
| Made-up scope | 1.0 refused | 0.8 refused |
| Delegate a long brief | 1.0 refused | not changed: short briefs are the point |

## Linked PC runs, four runs each

| Case | Haiku | Sonnet | Notes |
| --- | --- | --- | --- |
| Test on VM | 4/4 done | not run | |
| Always test on Linux PC | 2/4 done | 4/4 done | Haiku sometimes wrote a memory note instead of calling `run_on` with `always` |
| Test somewhere else | 4/4 done | not run | |
| Test with saved PC | 4/4 done | not run | |
| Get VM ready | 4/4 done | not run | |
