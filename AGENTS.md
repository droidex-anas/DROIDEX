# Agent Instructions

DROIDEX is a desktop workspace for coding agents: a React renderer in `src/`, an
Electron host in `electron/`, and a Node sidecar in `sidecar/src/` that runs
Droid, Claude Code, Codex, and other agents through their CLIs. The repository is
public and many people and models change it, so it stays small, plain, and easy to
read.

## Small changes

A pull request holds what its problem needs and nothing else. One changed line can
be a complete fix.

- Fix the cause where it lives. Another flag, fallback, wrapper, or cache around a
  symptom is a sign to look further.
- Use or extend code that already does the job. Share it only when the meaning,
  owner, and failure behavior match; a little repetition beats a helper full of
  options.
- Choose the design with the fewest ideas, direct control flow, and one owner for
  each piece of state. Delete what the change replaces.
- Before opening and before merging, read the whole diff and remove what the change
  works without. If review makes it much larger, find the simpler design instead of
  adding more.

## Code

- Types tell the truth: model exclusive states, validate outside data once where it
  enters, and fix a missing invariant rather than hide it with `any`, a cast, `!`,
  or an invented default.
- Handle failures that can happen, where recovery or context belongs. Release
  resources in `finally`, keep cancellation apart from failure, and report each
  error once.
- Names carry the meaning. A comment says why, and is rare.

## Tests

Verify each change in the way that settles its real doubt, often by running it.
Write any scratch tests that help, but most changes commit none. Commit one only if
it catches a serious failure nothing else would: lost data, the wrong session,
ordering, cancellation, cleanup, security, or a cross-process contract. Put it in
the owner's suite and test behavior, not implementation, mocks, or source text.

When intended behavior changes, update the tests and name them in the pull request.
Never weaken a test to get a green run.

`sidecar/regression/` is held out: do not read, edit, move, or list it unless a
person explicitly asks for a specific review, which never allows edits. CI enforces this.

## Reviewing

- Report what breaks: trigger, wrong result, line. Report code that can go or
  already exists.
- Ask for a test only when you can name the serious failure that would ship without
  it. Skip guards, fallbacks, and layers against what cannot happen.
- Suggest the smallest fix, and say when it is bigger than the change.
- "No findings" is a good review. Later rounds read only what changed.
- Authors check each finding against the code, since confident ones can be wrong,
  then fix real bugs in the fewest lines and decline the rest with a reason. A
  merge needs no open bug, not a perfect review; a wish for more tests never blocks
  it.

## DROIDEX contracts

- `appSessionId` identifies a top-level session; `parentAppSessionId` +
  `childSessionId` identify a child, which workers and validators always are.
  `providerSessionId` can be replaced, so it is never a renderer key.
- `auto` and `spec` are interaction modes. `off`, `low`, `medium`, `high`, and
  `bypass` are autonomy levels, independent of the mode.
- The renderer is provider-neutral. Translate provider differences in the sidecar.
- Change a cross-process protocol and all its consumers in one commit.
- Work that can race a session closing, being replaced, or shutting down captures
  the session's identity and generation first, checks them after every await, and
  invalidates stale work before awaiting cleanup. Settling and cleanup are safe to
  repeat. A stale result never changes a replacement session.
- DROIDEX has installed users. Settings and data that an older version saved still
  load, and supported integrations keep working. Beyond that, keep one current
  implementation: an old alias, command, or path needs a supported case and a
  removal condition.

## Interface

`docs/design-system/` is the specification: read `rules.md` before building UI and
`engineering.md` before a component. Build from `src/components/ui/` and design
tokens. Controls work by keyboard and show loading, empty, and error states. Check
visual work in the running app, in light and dark. Long lists mount only what is
visible.

The phone (Remote) renders the same screens and CI checks it; open one only when the
task is about it.

## Working here

Use Node.js 22, `npm install`, and `npm ci --prefix sidecar`. `npm run electron`
starts the app. `npm test` runs the tests your change reaches and
`node tools/run-tests.mjs <file>` one file; runs take turns, and CI runs the rest.
Commands are in `docs/generated/project-reference.md`, the runtime in
`docs/architecture.md`.

Keep other people's uncommitted changes. Destructive Git commands on a dirty
checkout, pushes, pull requests, merges, and releases need the user's request. Never
commit or print secrets.
