# DROIDEX telemetry

This folder records what DROIDEX measures, why it is measured, and the privacy
boundary. Sentry covers crashes and Release Health. PostHog counts how many
people use the app, through one daily event.

| File | Purpose |
| --- | --- |
| `product.md` | Product and privacy model |
| `current-state.yaml` | Audited implementation state |
| `tracking-plan.yaml` | Canonical measurement plan |
| `delta.md` | Current-to-target implementation status |
| `instrument.md` | Engineering guide for instrumentation |

Do not commit `.session-log.json`. Update these files whenever telemetry behavior
or collected data changes.
