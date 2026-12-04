# Agent Instructions

DROIDEX is an Electron app: a React renderer in `src/`, an Electron host in
`electron/`, and a Node sidecar in `sidecar/src/` that drives the Factory Droid
SDK.

## Visual design

`docs/design-system/` is the specification for how DROIDEX looks and feels.
Read `rules.md` before building UI and `engineering.md` before building a
component.

- Build from the primitives in `src/components/ui/` before writing ad-hoc UI.
- Use design tokens only: no raw hex, arbitrary values, Tailwind palette
  colours, or hand-made focus rings. `npm run quality:design-tokens` enforces
  this against `tools/design-token-baseline.json`.
- Check both light and dark in the running app before shipping a visual change.

## DROIDEX identity and runtime contracts

- `appSessionId`: stable top-level DROIDEX session identity.
- `parentAppSessionId`: owning top-level identity for a child.
- `childSessionId`: stable logical child identity within its parent.
- `providerSessionId`: replaceable backend identity, never the UI identity.
- `session`: universal runtime and UI concept; `mission`: AGI Mission Control
  behavior only.
- `auto`, `spec`, `agi`: interaction modes. `off`, `low`, `medium`, `high`:
  independent autonomy levels.

Workers and validators are parent-owned child sessions, not top-level
navigation sessions. Change cross-process protocol definitions and all of their
consumers in the same commit.

For work that can race session closure, replacement, or shutdown: capture the
stable identity and generation before starting, revalidate after every await
before applying results, invalidate stale work before awaiting external cleanup,
and make settlement and cleanup idempotent. Stale results must never mutate a
replacement session.

## Repository boundaries

- `sidecar/regression/` is the held-out suite of regression contracts. Do not
  edit it. CI fails changes there without the maintainer approval flow.
- `.claude/settings.json` denies built-in file reads and edits of that suite.
- Test files have an enforced 800-line cap excluding blank lines and comments.
  ESLint also rejects promise timers in tests; zero-delay event-loop yields are
  allowed.
- Do not weaken assertions or delete failing tests to get a green run. Honor CI
  gates, including coverage thresholds in `npm run test:ci`.

## Fast start

Use Node.js 22.

```bash
npm install
npm ci --prefix sidecar
npm run dev
```

For the full desktop app:

```bash
npm run electron
```

## Required validation

Run the checks that match the files you changed. For broad changes:

```bash
npm run format:check
npm run typecheck
npm run sidecar:typecheck
npm run electron:check
npm run test
npm --prefix sidecar run test
npm run docs:check
npm run build
```

For UI changes, also run `npm run quality:design-tokens`.

## Project map

- `src/`: React UI, store, hooks, and frontend tests
- `electron/`: Electron main process, preload scripts, and launcher
- `sidecar/src/`: bridge, Factory runtime, browser runtime, and sidecar tests
- `docs/`: architecture, generated reference, and design specification
- `tools/`: maintenance and validation scripts

## Environment variables

Start from `.env.example` for local overrides and `docs/generated/project-reference.md`
for the generated inventory.

## Secrets

Never commit, print, or paste secrets, tokens, personal data, or authenticated
payloads.

## Documentation upkeep

When scripts, environment variables, or onboarding commands change:

```bash
npm run docs:generate
npm run docs:check
```
