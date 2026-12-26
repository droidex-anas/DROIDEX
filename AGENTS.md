# Agent Instructions

DROIDEX is an Electron app: a React renderer in `src/`, an Electron host in
`electron/`, and a Node sidecar in `sidecar/src/` that drives the Factory Droid
SDK. Treat every change as production work that another strong engineer can
review and modify without reconstructing your reasoning.

## Judgment that automation cannot make

- Solve the actual cause at its owner. Do not patch symptoms with another flag,
  fallback, wrapper, cache, registry, or compatibility shim.
- Prefer the smallest coherent design: fewest concepts, direct control flow,
  precise names, and one authoritative owner for mutable state. Smallest means
  fewest ideas, not fewest lines.
- Reuse only when meaning, ownership, and failure behavior match. Tolerate
  small incidental duplication rather than making a shared helper lie through
  configuration. Delete superseded code, dead exports, stale comments, and
  test-only production seams.
- Keep types honest. Model exclusive states explicitly, validate untrusted data
  once at real boundaries, and do not silence missing invariants with `any`,
  broad casts, non-null assertions, or fabricated defaults.
- Handle only failures that can happen. Catch where recovery or context
  belongs, clean up owned resources in `finally`, distinguish cancellation
  from failure, and never swallow errors or log the same failure at every
  layer.
- Comments are sparse and explain why. Prefer clearer names or simpler code
  over explanatory prose.

## DROIDEX contracts

- `appSessionId` is stable top-level identity; `parentAppSessionId` +
  `childSessionId` is stable child identity. `providerSessionId` is replaceable
  backend identity and never a renderer key.
- `session` is the universal runtime concept; `mission` is AGI Mission Control
  behavior only. `auto`, `spec`, and `agi` are interaction modes; `off`, `low`,
  `medium`, `high`, and `bypass` are independent autonomy levels.
- Workers and validators are parent-owned child sessions, not top-level
  navigation sessions. Change cross-process protocol definitions and all
  consumers in the same commit.
- Renderer code stays provider-neutral; translate provider differences at the
  bridge boundary rather than pretending providers are identical.
- For work that can race session closure, replacement, or shutdown: capture
  stable identity and generation before starting, revalidate after every await
  before applying results, invalidate stale work before awaiting external
  cleanup, and make settlement and cleanup idempotent. Stale results must never
  mutate a replacement session.
- Maintain one canonical current implementation. Legacy readers, aliases, dual
  commands, fallback fields, and migrations require an explicit supported case
  and removal condition. Never use this policy to discard user data or break a
  supported integration.

## Interface work

`docs/design-system/` is the interface specification. Read `rules.md` before
building UI and `engineering.md` before building a component; its first section
is the order to work in. Build from `src/components/ui/` primitives before
ad-hoc UI, use design tokens and the sizes in `rules.md` rather than raw values,
and check both light and dark in the running app for visual work.

Controls must work, be keyboard-accessible, and represent loading, empty, and
error states.

The phone (Remote) renders these same screens. Build and check for desktop; do
not open, screenshot or test a phone unless the task is about it.
`tests/integration/phone.spec.ts` checks phone layouts in CI, and each release
deploys the phone app by itself.

Large lists mount only what is visible; measure real render cost
before shipping list-shaped changes.

## Tests and verification

Verify the change in the way that resolves its real uncertainty. Tests are one
tool, not a ceremony; no new test is a valid outcome for mechanical or visual
edits. Add a durable test only when it names meaningful behavior, a real
regression, or a cross-process contract not already protected. Put it at the
narrowest owner boundary.

Prefer deterministic tests for data integrity, session targeting, ordering,
cancellation, cleanup, security boundaries, and cross-process contracts. Do not
mirror implementation details, mock-only behavior, source text, exact fake call
sequences, or giant snapshots. Existing tests are the regression record: when
intended behavior changes, name changed assertions in the pull request; never
weaken tests merely to make a run green.

`sidecar/regression/` is held out. Do not read, edit, move, inventory, or audit
it unless a human explicitly delegates a specific review; review never
authorizes edits. CI mechanically enforces its approval boundary.

## Orientation

Use Node.js 22. Install with `npm install` and `npm ci --prefix sidecar`; run
the app with `npm run dev` or the desktop shell with `npm run electron`.
`docs/generated/project-reference.md` is generated from the repository and is
the command/environment inventory. `docs/architecture.md` is the detailed
runtime reference when crossing renderer, Electron, sidecar, browser, history,
or Canvas boundaries.

Preserve unrelated user changes, never run destructive Git operations on a
dirty checkout without explicit permission, and do not infer authorization for
pushes, PRs, merges, or releases. Never commit or print secrets.

Locally, run `npm run test:changed`: it runs the tests your changes reach, at
low priority, and only one test run is active per machine, so expect to wait
your turn. Leave the full suites, the build, and repository-wide lint to CI,
which runs them on every pull request into `main` or an integration branch. To
rerun one file, use `node tools/run-tests.mjs <file>`.
