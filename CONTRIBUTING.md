# Contributing to DROIDEX

DROIDEX is open source under the [Apache License 2.0](LICENSE), and
contributions are genuinely welcome. Bug reports, fixes, features,
documentation, and design feedback all move the project forward.

This guide covers how to get the app running, what the project expects from a
change, and how to get that change merged. Everything here is meant to be
followed by a first-time contributor without asking anyone for context.

By participating you agree to the [Code of Conduct](CODE_OF_CONDUCT.md).

## What DROIDEX is

DROIDEX is a macOS desktop workspace for coding agents. It is an Electron
application with three processes you will hear about constantly:

| Area | Path | Role |
| --- | --- | --- |
| Renderer | `src/` | React UI, store, hooks |
| Host | `electron/` | Electron main process, preload, launcher |
| Sidecar | `sidecar/src/` | Node service that drives the agent CLIs |

`docs/architecture.md` explains how they talk to each other. Read it before any
change that crosses a process boundary.

## Ways to contribute

- **Report a bug.** Open a [bug report](https://github.com/droidex-anas/droid-maxxing/issues/new?template=bug_report.yml)
  with your macOS version, DROIDEX version, and the steps that reproduce it.
- **Propose a feature.** Open a [feature request](https://github.com/droidex-anas/droid-maxxing/issues/new?template=feature_request.yml)
  describing the problem before the solution.
- **Pick up an issue.** Anything labelled `good first issue` or `help wanted` is
  fair game. Comment on it so two people do not build the same thing.
- **Improve the docs.** Unclear setup steps and stale runbooks are real bugs.
- **Ask a question.** Use
  [Discussions](https://github.com/droidex-anas/droid-maxxing/discussions) for
  anything that is not a bug or a concrete proposal.
- **Report a vulnerability.** Do not open a public issue. Follow
  [SECURITY.md](SECURITY.md).

## Before you write code

For anything beyond an obvious fix, open an issue first and wait for a
maintainer to agree on the approach. A short discussion up front is much cheaper
than a rejected pull request, and it lets the maintainer tell you if the work
collides with something already in flight.

Typos, broken links, small documentation fixes, and clearly-scoped bug fixes do
not need an issue. Just open the pull request.

Agreement on an approach is not a guarantee of merge. The maintainer owns the
roadmap and the final call on what ships.

## Development setup

You need **Node.js 22**, npm, and macOS 13 or later. DROIDEX drives agent CLIs (Factory
Droid, Claude Code, Codex) and can install the Factory Droid CLI for you during
onboarding.

```bash
git clone https://github.com/<your-username>/droid-maxxing.git
cd droid-maxxing
npm install
npm ci --prefix sidecar
```

Run the full desktop app:

```bash
npm run electron
```

Run the renderer alone, against Vite's dev server:

```bash
npm run dev
```

To run your development build beside an installed copy of DROIDEX, give it its
own port and profile directory so the two do not fight over the same state:

```bash
ELECTRON_START_URL=http://127.0.0.1:1421 BRIDGE_PORT=8766 \
DROIDEX_USER_DATA_DIR="$HOME/Library/Application Support/DROIDEX-dev" \
npm run electron
```

Copy `.env.example` to `.env` for local overrides. It documents every supported
environment variable.

## Engineering standards

**[`AGENTS.md`](AGENTS.md) is the authoritative engineering guide for this
repository, and it applies to human contributors too.** It is the difference
between a patch that gets merged and one that sits in review. The short version:

- Deliver the smallest coherent solution. Fewest concepts, not fewest lines.
- Read the implementation, its callers, and its existing tests before editing.
- Trace a bug to its actual cause. Do not paper over a symptom with another
  flag or fallback.
- Search for an existing helper, hook, or type with `rg` before adding one.
- Keep the renderer provider-neutral; translate CLI-specific behaviour at the
  bridge boundary.
- Follow the design system in `docs/design-system/`: build UI from the
  primitives in `src/components/ui/` and use design tokens only, never a raw
  colour or an arbitrary value.
- Production files stay under 500 lines. Crossing that line needs a reason.
- Delete what you supersede: no dead exports, unused props, or stale comments.
- Comments explain *why*, sparingly. Prefer a clearer name over a comment.

On tests, this project deliberately does **not** want padded pull requests. "No
new tests" is a normal and accepted outcome, for a bug fix too. Write as many
scratch tests as help you work, then commit only one that would catch a real
failure nothing else catches, such as lost data, a wrong session target, broken
ordering, cancellation, cleanup, or a cross-process contract. Keep the existing
suites green and update the tests your change affects.

The concrete limits:

- One owner suite per contract, normally one suite per production module.
  Existing `SessionManager` topic suites cover distinct facade integration
  contracts; they are an exception, not a pattern for new splits.
- Test files have an 800-line cap, excluding blank lines and comments. Only
  existing lint-suppressed files may exceed the cap; justify any growth of those
  exceptions in the pull request.
- No sleeps or wall-clock thresholds in unit tests; timing belongs
  to `npm run quality:perf-gates`.
- Coverage floors in `test:ci` are a floor, not a target. CI measures them on
  `main`. Never add a test to raise a number.
- When a change breaks an existing test, fix the change. Rewrite the test only
  for an intended behaviour change, and say so in the pull request.
- `sidecar/regression/` holds regression contracts excluded from agent searches
  and audits. A human may explicitly delegate review of specific diffs, never
  edits. `npm test` skips it; CI runs it on every pull request. Claude Code's
  built-in file guards do not isolate shell subprocesses or Git history; a
  separately controlled checkout or runner is needed to withhold source.

For a deliberate held-out change, a maintainer with repository write access
must review and add `regression-approved`. The label event records approval of
that PR's current head and base; remove and re-add it after either changes.
Removing it revokes approval. Workflow reruns reuse the record.

Repository enforcement also needs the trusted
`.github/workflows/regression-guard.yml` and `tools/check-regression-approval.mjs`
on the default branch, plus `Held-out regression suite unchanged` required from
GitHub Actions and branches required to be up to date before merging in the
rules for every target branch. Approval records bind the evaluated head and
base; commit statuses do not guarantee fresh evaluation between PR events.
Base-only pushes do not trigger the guard, and strict checks do not force an
update when the new base is already in the head. After a base change, rerun the
guard and renew any held-out approval before merging.
The guard also requires one open PR per head commit. Close a duplicate PR or
move it to another commit, then rerun the guard and renew any held-out approval.
Delivering these files to another branch does not activate it or configure
branch protection.

GitHub blocks `pull_request_target` in public repositories by default, which
stops the guard with `startup_failure`. An Actions policy (Settings > Actions >
Policies) must allow that event for `.github/workflows/regression-guard.yml`
only. The guard must never check out or run pull request code.

## Validating your change

Run the checks that match what you touched. CI runs the full suites on every
pull request, so you rarely need them locally:

```bash
npm run format:check        # Prettier
npm run typecheck           # Renderer TypeScript
npm run sidecar:typecheck   # Sidecar TypeScript
npm run electron:check      # Electron main-process syntax
npm test                    # Tests your changes reach
npm run docs:check          # Generated docs are in sync
npm run build               # Production build
```

`npm test` compares with `origin/main` and follows imports from the
files you changed. Pass another base with `-- --changed=origin/my-base`. It
skips the slow Canvas compiler tests locally unless the change touches Canvas,
its kits, its compiler, or its test fixtures; CI runs them on every pull
request. When a change reaches more than 40 test files it runs the nearest 40
and leaves the rest to CI. `npm run test:all` runs every suite.
Test runs take turns across every checkout on the machine, and a run that
crashes gives up its turn.

`npm run lint` blocks CI on new errors. The existing backlog is recorded in
`eslint-suppressions.json`; never add to it to get a green run. When you fix old
errors, prune it with `npx eslint . --prune-suppressions`; lint fails until you
do, so the backlog only shrinks.

If you changed scripts, environment variables, or onboarding commands,
regenerate the docs:

```bash
npm run docs:generate
npm run docs:check
```

For UI work, run `npm run quality:design-tokens` and look at the change in the
running app, in light and dark. A passing build is not visual verification.

Performance-sensitive changes are validated with the deterministic replay
harness, not intuition:

```bash
npm run perf:replay -- --scenario streaming
npm run perf:compare
npm run perf:gates
```

The pre-commit hook lints and formats staged files, then runs the file-size,
tech-debt, typecheck, design-token, and Electron syntax gates that they can affect,
so most mistakes are caught before you push.

## Commits

Use [Conventional Commits](https://www.conventionalcommits.org/):

```
feat(sidecar): stream Codex tool events through the bridge
fix(sessions): keep a replaced session from applying stale results
docs(contributing): document the DCO sign-off
```

Common types here are `feat`, `fix`, `perf`, `refactor`, `docs`, `test`,
`style`, `build`, and `chore`. Keep each commit focused and buildable, and write
a plain message that says what changed and why. No generated trailers.

### Sign your commits (DCO)

DROIDEX uses the [Developer Certificate of Origin](https://developercertificate.org/).
It is a one-line statement that you wrote the code you are submitting, or
otherwise have the right to submit it. You keep the copyright in your work; you
license it to the project under Apache 2.0.

Add the sign-off by committing with `-s`:

```bash
git commit -s -m "fix(sessions): keep a replaced session from applying stale results"
```

That appends a trailer using your configured git name and email:

```
Signed-off-by: Jane Doe <jane@example.com>
```

Every commit in your pull request needs one, and CI checks this. If you forgot,
fix the last commit with:

```bash
git commit --amend -s --no-edit
git push --force-with-lease
```

For a whole branch:

```bash
git rebase --signoff main
git push --force-with-lease
```

## Opening a pull request

1. Branch from `main` in your fork, named for the work:
   `fix/stale-session-results`, `feat/codex-tool-events`.
2. Make the change, run the relevant checks, and sign off your commits.
3. Push and open a pull request against `main`.
4. Fill in the pull request template: what changed, why, and which checks you
   actually ran. Never claim a check you did not run.
5. Include screenshots or a short recording for anything visual.

Keep the diff small. A one-line fix is a complete pull request, and nobody will
ask you to pad it. Before you open it, read the whole diff and delete what the
change works without. Unrelated reformatting, import reordering, and
drive-by renames make a change harder to review and will be asked out. If a
mechanical move and a behaviour change are both large, split them into separate
commits so a reviewer is not hunting for logic inside a rename.

## Review

A maintainer reviews every pull request. CI must be green and the DCO check must
pass before review. Expect questions about naming, ownership of state, failure
handling, and whether a simpler version of the change exists. The bar is
readability by the next person, not just working code.

You do not have to accept every comment, from a bot or a person. Fix the real
bugs in the fewest lines, and decline a request for extra tests, guards, or
layers with one line of reason. A merge needs no open bug, not a perfect review.
Reviewers follow the "Reviewing" section of
[`AGENTS.md`](AGENTS.md).

Push follow-up commits rather than force-pushing during review, so reviewers can
see what changed. Squashing happens at merge.

If a pull request goes quiet, a polite ping after a week is welcome.

## Licensing of contributions

Contributions are accepted under the [Apache License 2.0](LICENSE), the same
license as the rest of the project. You keep the copyright in your work. Your
DCO sign-off is your statement that you have the right to submit it under that
license.

If a change includes third-party code, say so explicitly in the pull request and
name its license, so it can be attributed correctly in `NOTICE`.

Forking for your own product is allowed and encouraged. See
[TRADEMARKS.md](TRADEMARKS.md) for what you must do to credit DROIDEX and make
clear that your fork is a fork.
