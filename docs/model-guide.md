# Model guide

Which model and thinking level give the best value for a kind of work. Agents get
the short form of it with `check_limits`, as advice to weigh against the task: they
can go lower for a small one and higher for a hard one, and what you ask for comes
first. The short form is `sidecar/src/sidebar/modelGuide.ts`; change both together.

Checked on 2026-12-31. Costs are API prices. Nobody publishes how fast a level uses
up a subscription, so read them as a rough guide.

## What a teammate on Auto usually runs on

The first model below that a harness you are signed in to offers and has room for, on
the login with the most room left. A Reviewer skips the model that wrote the work.
The lists live in `sidecar/src/teammates/goodModels.ts`, and each goes on with the one
for building.

| Work | In order | Why the first | Evidence |
| --- | --- | --- | --- |
| Building, and teammates you make | Opus 5.6 medium, Sonnet 5.6 high, GPT-6.2 Sol xhigh, GPT-6.3 Astra medium, Gemini 4 Neon medium | 57.6 on the [coding agent index][aa] for $1.64 a task | Strong |
| Review | Sonnet 5.6 high, Gemini 4 Neon high, GPT-6.2 Sol high, Kimi K3.1 Pro high | Finds [74% of the serious bugs][vb] for $0.68 a review; Sol finds 67% for $0.57, Neon 50% but is [rarely wrong][capy] | Fair |
| Bug triage | GPT-6.3 Astra high, GPT-6.2 Sol high, Opus 5.6 high | Found and fixed [60 of 105 hidden bugs][hunt], against 65 at max | Fair |
| QA | GPT-6.1 Terra medium, Gemini Helium xhigh | Nearly the [most real bugs][qa] found by using web apps, at $0.53 each | Fair |
| Design | Opus 5.6 high, Gemini Helium xhigh, GPT-6.3 Astra high | [Third in blind votes][web] at 40% of the leader's cost | Fair |
| Research | Gemini Helium xhigh, GPT-6.2 Sol high, Gemini 4 Neon high | [91% on finding and checking sources][research], and says when it does not know | Fair |
| Writing | Sonnet 5.6 medium, Gemini 4 Carbon medium | Close to the leaders in [blind votes][writing] for a quarter of the cost | Thin |

## What more thinking buys

The score at each level, with the price of a task. Compare along a row, not between
tests.

| Model | Test | low | medium | high | xhigh | max |
| --- | --- | --- | --- | --- | --- | --- |
| Opus 5.6 | [Building][aa] | 57.5, $1.56 | 57.6, $1.64 | 58.7, $2.06 | 59.7, $3.11 | 59.8, $10.92 |
| Opus 5.6 | [Review][vb] | 53, $0.38 | 70, $0.93 | 73, $1.23 | 72, $2.29 | |
| Sonnet 5.6 | [Building][aa] | 48.5, $0.51 | 50.2, $0.66 | 53.6, $1.00 | 57.2, $1.68 | 57.3, $3.93 |
| Sonnet 5.6 | [Review][vb] | 51, $0.20 | 68, $0.43 | 72, $0.68 | 72, $1.57 | |
| Fable 5.2 | [Building][aa] | 48.0, $2.49 | 53.0, $2.89 | 58.2, $7.51 | 58.5, $15.47 | 55.7, $44.22 |
| GPT-6.3 Astra | [Building][codex] | 34, $0.52 | 50, $1.05 | 54, $2.15 | 54, $3.35 | 55, $6.20 |
| GPT-6.3 Astra | [Review][vb-all] | 33, $0.18 | 61, $0.41 | 75, $1.28 | 77, $2.68 | |
| GPT-6.2 Sol | [Building][codex] | 37, $0.33 | 45, $0.57 | 47, $0.76 | 50, $0.90 | 49, $1.22 |
| GPT-6.2 Sol | [Review][vb-all] | 49, $0.09 | 67, $0.31 | 75, $0.57 | 75, $0.82 | |
| Gemini 4 Neon | [Building][cursor] | 45.5, $1.26 | 57.7, $3.07 | 63.7, $6.54 | 65.4, $10.67 | |
| Gemini 4 Carbon | [Building][cursor] | 55.0, $8.64 | 60.4, $7.22 | 61.5, $8.52 | | |
| Gemini Helium | [Building][cursor] | 29.0, $0.21 | 45.3, $0.78 | 54.7, $2.04 | 57.4, $2.01 | |

Medium is the usual start. High pays off in review and debugging more than in
building. Max can score lower than the level below it.

## What to keep in mind

- Most review tests come from companies that sell reviews, and their boards disagree
  on the order. Claude 5.6 may have seen some of the pull requests in training.
- No test was found by level for small edits, triage or web research on current
  models, and only one model has one for browser work. The levels there are a
  judgement.
- The QA test covers GPT-6.1 and Claude 5.5, not the newest models. The triage test
  is one author's, on two repositories, and moves by 9 to 13 points between runs.
  Nothing found measures technical writing.
- The GPT review rows, and the Fable and Helium building rows, were read once and not
  checked a second time.
- Models change every few weeks. Date the numbers when you change them.

[aa]: https://artificialanalysis.ai/agents/coding-agents
[codex]: https://artificialanalysis.ai/agents/coding-agents/comparisons/codex-vs-claude-code
[cursor]: https://cursor.com/evals
[vb]: https://github.com/greptileai/validation-bench/blob/main/results/claude-5.6.md
[vb-all]: https://validationbench.com/validation-bench/results.mjs?v=7
[capy]: https://capy.ai/resources/ai-code-review-benchmark
[hunt]: https://github.com/phuryn/bug-hunt-bench
[qa]: https://github.com/momentic-ai/qa-bench
[web]: https://arena.ai/leaderboard/code/webdev
[research]: https://www.benchleader.com/benchmarks/livebench_research
[writing]: https://arena.ai/leaderboard/text/creative-writing
