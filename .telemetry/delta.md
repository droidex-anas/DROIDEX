# Telemetry delta: current to target

The target contains one product analytics event, `app_active`, sent to PostHog.
Sentry is intentionally used only for operational observability and Release
Health.

## Operational change

| Change | Status | Why |
| --- | --- | --- |
| Store the user ID and PC ID before Sentry initializes | Code complete; packaged smoke pending | Attributes the first Release Health session correctly |
| Start packaged app sessions with the pseudonymous user ID | Code complete; packaged smoke pending | Enables active-profile and observed release-adoption counts |
| Disclose and control automatic diagnostics | Implemented | Users can disable reporting and reset the IDs |
| Keep default PII, breadcrumbs, and performance tracing disabled | Retained | Preserves the documented privacy boundary |
| Count daily, weekly and monthly users with one PostHog event | Implemented | Release Health and downloads do not say how many people use the app |
| Add custom Sentry analytics messages | Rejected | Sentry messages are not a product analytics API |

Target event accounting: 1 add + 0 rename + 0 keep = 1 event.
