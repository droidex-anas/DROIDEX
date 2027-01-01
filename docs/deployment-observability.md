# Deployment Observability

Start with the human release checklist in [`releasing.md`](releasing.md). This
document records the deeper controls, trust boundaries, and operational checks.

This project observes release readiness through GitHub Actions, verified build
artifacts, updater configuration, private crash intake, and local runtime logs.

## Pre-release signal checklist

Before cutting or promoting a desktop build, verify the latest default-branch CI run is green for:

- Frontend tests
- Sidecar tests
- Frontend typecheck
- Sidecar typecheck
- Electron checks
- Production build
- Format check
- Documentation check
- Coverage floors

The CI workflow is defined in `.github/workflows/ci.yml`. Each job uses Node.js 22 and runs the same commands documented in `README.md` and `AGENTS.md`.

## Deployment configuration to capture

Record these values with each release candidate:

| Variable | Why it matters |
| --- | --- |
| `DROIDEX_UNSIGNED_RELEASE_BUILD` | Enables the fail-closed unsigned website release configuration |
| `DROIDEX_RELEASE_BUILD` | Enables the fail-closed signed/notarized release configuration |
| `CSC_LINK` | Developer ID Application certificate supplied through CI secrets |
| `DROIDEX_SIGNING_CERT_P12_BASE64` / `DROIDEX_SIGNING_CERT_PASSWORD` | Stable self-signed certificate and its export password in protected release secrets |
| `APPLE_API_KEY_P8_BASE64` | Base64-encoded App Store Connect key materialized as a temporary `.p8` file in CI |
| `APPLE_API_KEY_ID` / `APPLE_API_ISSUER` / `APPLE_TEAM_ID` | Apple identities used for notarization and signature verification |
| `SENTRY_DSN` | Public client DSN embedded for crash and `/bug` reporting |
| `SPARKLE_PRIVATE_KEY` | EdDSA private key used only in protected release automation to sign unsigned-app update feeds and ZIPs |
| `DROIDEX_RELEASE_TOKEN` | Fine-grained token with Contents write and Administration read access only to the `droidex-releases` mirror |

The current `macos-release` GitHub environment requires `SENTRY_DSN`,
`SPARKLE_PRIVATE_KEY`, and `DROIDEX_RELEASE_TOKEN`. Add the Apple credentials
only when the workflow is deliberately converted to the future Developer ID
path. The environment's deployment policy admits `v*` tags only and disables
administrator bypass. The workflow also requires the tagged commit to be
exactly versioned and already contained in `origin/main`. Keep real secrets out
of release notes and CI logs. The release token is exposed only to the preflight's
mirror checks, the download of previous releases, and the mirror job. The release
in this repository uses the workflow's own token, which can write releases only in
the publish job.

Release secrets also require a real approval boundary. Before pushing a release
tag, configure a required environment reviewer and protected `main`/tag rules.
If the repository plan cannot enforce those controls, keep release-capable
write access owner-only or remove the release secrets between supervised
releases. A `v*` deployment policy limits eligible refs; it does not stop a
write collaborator from changing a workflow.

Run `npm run release:preflight:unsigned` for the current free distribution path.
It verifies the visibility of both repositories, immutable releases,
the unsigned disclosure, exact remote commit, Sparkle configuration,
architecture-specific signed feeds, checksums, DMGs, packaged native modules,
and canonical SQLite schema.

Run `npm run release:preflight` before a future Developer ID release. It verifies the
repository identity and visibility, immutable release policy, environment tag
protection, secret names (never values), local Developer ID identity, workflow
syntax, exact `origin/main` commit, and fully verified local artifacts. Any
failure blocks tagging.

## Canonical release path

The website release is self-signed when the certificate secrets are configured,
otherwise ad-hoc signed. It has no trusted Developer ID signature and is not
notarized. See [the one-time signing setup](releasing.md#one-time-free-signing-setup).
It does not require an Apple Developer Program subscription. Build with
`DROIDEX_UNSIGNED_RELEASE_BUILD=1`, inject `SENTRY_DSN` from protected release
configuration, generate both Sparkle appcasts with `npm run sparkle:appcast`,
and run the unsigned preflight. Publish only these immutable public assets:

- `droidex-arm64.dmg` and `droidex-x64.dmg`
- `droidex-arm64.zip` and `droidex-x64.zip`
- `appcast-arm64.xml` and `appcast-x64.xml`
- `SHA256SUMS`

The website should link Apple-silicon users to the arm64 DMG and Intel users to
the x64 DMG. Because the app is not Developer ID-signed or notarized, the first
launch requires the user to approve DROIDEX in macOS System Settings > Privacy
& Security > Open Anyway.
The DMG includes an **Open Privacy & Security** shortcut beside the Applications
alias. After macOS blocks the first launch, users can double-click that shortcut
to open the required settings pane directly; macOS still requires the user to
click **Open Anyway** and authenticate.
That friction is intentional until Developer ID signing and notarization are
enabled.

Sparkle 2.9.5 is downloaded from its pinned official release and verified by
SHA-256 during the build. Each architecture reads only its matching HTTPS
appcast. The appcast and enclosed ZIP are signed with DROIDEX's EdDSA key;
release verification checks both signatures against the public key embedded in
the app. DROIDEX downloads updates in the background unless the user turns
automatic updates off, and installs one only when they restart into it or next
quit.
Keep the private key only in the macOS Keychain and the protected
`macos-release` GitHub environment.

`.github/workflows/release-macos.yml` is the only production publisher. A tag
whose name exactly matches the source package version and is already
contained in `main` runs all release gates, builds the Intel and
Apple silicon packages, signs both Sparkle appcasts, verifies the artifacts,
and generates `SHA256SUMS`.

The workflow publishes these files as a release of this repository, then copies
them to the `droidex-anas/droidex-releases` mirror for installs up to 1.8.3.
`tools/publish-release.sh` does both: it creates a draft, uploads the files,
compares every remote digest with the local file, and publishes only after that
succeeds. Keep immutable releases on in both repositories so published tags and
assets cannot be replaced. The mirror itself contains only public download
documentation.

A future Developer ID release must deliberately convert this same workflow to
the signed/notarized `DROIDEX_RELEASE_BUILD=1` path and run
`npm run release:preflight`. That path uses `latest-mac.yml` and blockmaps for
electron-updater. Do not enable the free Sparkle and paid Developer ID paths for
the same tag.

Do not attach `builder-debug.yml`, source maps, `.env` files, certificates, or
source archives. Electron application JavaScript shipped inside the
DMG remains inspectable by users; keep secrets and privileged server logic out
of the client.

## Runtime health checks

After installing a candidate build:

1. Launch the app and confirm the renderer loads.
2. Complete onboarding or confirm existing settings load.
3. Start a Droid session and verify sidecar connection status.
4. Confirm CLI discovery or installation works on a clean machine.
5. Confirm the macOS menu exposes Check for Updates, Privacy & Security,
   standard Edit actions, safe Reload actions, Window actions, and Help. Packaged
   builds must not expose Developer Tools.
6. Trigger an update check against the published feed.
7. Inspect Electron and sidecar logs for bridge authentication, download, or update errors.
8. On the oldest supported macOS release, double-click the DMG's Privacy &
   Security shortcut and confirm it opens the correct system pane.

Before promoting every update after the first release, install the previous
public version on a clean test account and confirm it discovers the
architecture-matched appcast, verifies the signed ZIP, installs, and relaunches
into the candidate version. The first release has no N-1 candidate; it instead
requires native Sparkle-load, signed-feed, signed-archive, and packaged-runtime
verification. A future Developer ID release additionally requires Gatekeeper,
notarization, and stapling checks.

The direct-download app is not App Sandbox–restricted. It asks macOS for access
to Desktop, Documents, or Downloads only when the user selects a protected
project location. Every build runs with the hardened runtime, so it declares
Apple Events: a script an agent runs with `osascript` can ask to control
another app, and macOS asks the user once for each app it names. The
microphone is requested only when the user starts a voice conversation.
Accessibility, Screen Recording and Full Disk Access are requested only from
Settings > Computer use, which shows whether macOS really allows each one.
Camera access is never requested.

The sidecar uses Electron's bundled Node 24 runtime and its built-in
`node:sqlite`; users do not install or download SQLite. The canonical session
index is `~/.factory/droidex/session-index.sqlite`. It is DROIDEX-owned derived
state built from raw Factory session history under `~/.factory/sessions`.

## Crash and bug intake

Sentry captures uncaught main/renderer/native crashes and sidecar exits.
DROIDEX discards native dumps without a Crashpad process type before upload.
This excludes unclassified crashes from both external tools and DROIDEX.

The
`/bug` and `/feedback` composer commands open the private feedback form. A
successful submission creates a sortable `RPT-…` report ID that remains visible
and copyable until the user dismisses the receipt. DROIDEX shows that receipt
only after Sentry returns the same event ID that DROIDEX submitted. This confirms
that Sentry accepted the envelope, not that it has already been indexed or shown
in a particular Issues filter. Missing or mismatched acknowledgments, network
failures, timeouts, rate limits, and server errors keep the form open with its
entered details for retry.

Manual reports use an explicit payload allowlist. They contain the details and
category selected by the user, the report ID, the
[user ID and PC ID](#identity-and-privacy) or an ID made for that one report,
app version, macOS version, CPU architecture, Electron/Chromium/Node versions, and packaged status. DROIDEX does not attach
chats, prompts, project files or paths, browser content or history, logs,
environment variables, API keys, GitHub credentials, network requests, or
breadcrumbs to manual reports. The UI states this boundary before submission.

Crash reporting retains exception messages and stacks plus the default Electron
runtime, device, screen, GPU, module, source-context, ANR, and crashed-URL
diagnostics needed to debug failures. These include the time zone, the locale, and
total and free memory. Native crashes can include minidump
attachments, whose process-memory snapshot may contain incidental sensitive
data. Requests, breadcrumbs, and user fields other than the random
user ID are removed from JavaScript crash events. Default PII and performance
tracing remain disabled, but those controls do not make crash artifacts free of
incidental sensitive data. Restrict Sentry project access to release/incident
operators and configure retention in Sentry before public distribution.

Packaged app launches also create Sentry Release Health sessions. DROIDEX stores
the user ID and PC ID before Sentry starts and puts the user ID on each envelope as it
leaves, and the PC ID on each crash, so Release Health can report app sessions, unique active users, crash-free sessions, and
observed version adoption without intentionally collecting account identity or
product activity. The user ID is shared by a user's linked
PCs. Both IDs live in the Electron user-data directory: they can survive an app
update or reinstall and reset when that directory is removed, so neither proves a
person or a physical device. Development sessions are isolated under the
`development` environment and must not be included in production usage counts.

Automatic diagnostics are enabled by default in release builds and disclosed in
the README and **Settings → Privacy & diagnostics**. Changing the preference
restarts DROIDEX so the Electron SDK initializes exactly once before app
readiness. Disabling closes the Sentry client and deletes the stored IDs,
unless counting is on and still uses them. Explicit `/bug` and `/feedback`
submissions remain available because they are sent only after the user reviews
the manual-report boundary and chooses Submit; while automatic diagnostics are
disabled, even with counting on, each report uses an ID made for that one report
and not stored.

Sentry is operational observability, not product analytics. DROIDEX does not use
Sentry messages as analytics events and does not track clicks, prompts, commands,
project names, file paths, browser activity, or session content. Installation
counting lives in a separate system described in
[Anonymous usage counting](#anonymous-usage-counting); measuring features or
funnels would need its own privacy review before anything beyond that one event
is collected.

Connect the private Sentry project to the source repository using Sentry's
server-side GitHub integration and an issue alert rule. No GitHub token belongs
in the DMG. Upload private source maps from release CI only; never attach source
maps to the public GitHub release.

## Incident triage

If a deployment causes user impact:

1. Stop promotion of the current release candidate.
2. Capture OS version, app version, CPU architecture, and the public release tag.
3. Reproduce with `npm run electron` when possible.
4. Run the relevant runbook in `docs/runbooks.md`.
5. File the fix with the failing CI command and observed runtime log excerpt.

## Anonymous usage counting

DROIDEX counts how many people use it through one PostHog event. No screen,
click, command, setting, harness, prompt or session content is recorded.
`electron/usageAnalytics.cjs` owns all of it and sends the event with a plain
HTTP request, so no analytics SDK ships in the app.

| Event | When | Properties |
| --- | --- | --- |
| `app_active` | Once per PC on each local day a DROIDEX window gets focus | `app_version`, `platform`, `architecture`, `new_install`, `pc_id`, `linked_pcs` |

The event is sent when a window gets focus, not at launch, so an app left open
for a week counts on the days someone returns to it. A report that fails is
tried again at the next focus and never delays or stops the app.

`new_install` is true on the first event of an installation that started with an
empty `userData`. It is false for someone who already used DROIDEX and updated
into a build that counts, or who turned counting off and on again.

### Identity and privacy

`electron/anonymousIdentity.cjs` owns two random UUIDs in
`<userData>/usage-analytics.json`. They survive restarts and updates, and are never
derived from hardware, a username, an account or a network address.

| ID | Stands for | PostHog | Sentry |
| --- | --- | --- | --- |
| User ID (`installationId` in the file, its name from older versions) | A person: linked PCs share it, so they count once | `distinct_id` | `user.id`, session `did` |
| PC ID | One PC | `pc_id` | `pc_id` tag on crash events and bug reports, not on sessions |

A person whose PCs are not linked still counts once per PC. `linked_pcs` is how
many other PCs this one is linked with. The user ID opens nothing and must never
decide access. The same file keeps the last content of each kind that was sent, for
Settings.

Linked computers share the user ID and the counting switch over their sealed link.
`electron/linkedUser.cjs` decides what follows, and keeps how far this PC is in
`<userData>/user-link.json`:

- A computer that joins notes that first, and sends nothing until it has the user ID
  of the computer that invited it. It keeps its PC ID. If counting was off on it, it
  goes off on all of them.
- New IDs or a changed counting switch on one computer apply to all of them, also to
  one that was off at the time: the later change wins. Each gets a new PC ID too.
- A computer that leaves makes a new user ID and a new PC ID, and the others keep
  theirs. So does one that was removed, unless it still has computers of its own:
  they all keep the shared user ID.
- A worker never gets the user ID and sends nothing. A computer with DROIDEX that
  joined as a worker sends only the bug reports its user writes.

Each event sets `$process_person_profile` to false, so PostHog keeps no profile,
and `$geoip_disable` to true, so it looks up no location. PostHog still receives
the connection's IP address; keep it from being stored under **Settings >
Project > Privacy > Discard client IP data**.

`Settings > Privacy & diagnostics > Anonymous usage analytics` is on by default
and separate from the crash report switch. Turning it off stops a report that is
on its way and deletes both IDs and what was recorded under them. `DROIDEX_DISABLE_USAGE_ANALYTICS=1`
stops counting for one launch without deleting anything.

The two switches stay independent, under one rule: **turning counting off deletes
the IDs, and crash reports, if they are on, go on with new ones.** So an ID that
was counted is never sent again. An app session that began before the user ID
changed is not reported after it, because its session ID would connect the two.
For the same reason Sentry's trace ID and the exact app start and boot times are
removed from everything sent, and Crashpad's own random ID, which is in every
native crash dump, is deleted with the user ID. Crashpad makes a new one at the
next start.

Renewing gives new IDs, and nothing sent later carries the old ones, with native
crash dumps as the exception: one made before the change and not sent yet goes out
under the new user ID but still holds Crashpad's old one, and the memory in any
dump can hold incidental data. New IDs do not promise that two reports can never
be matched by their other details, such as the PC model, time zone or memory.

Turning crash reports off deletes the IDs only when counting is off too, because
counting a person anew for that would count them twice. Sentry gets the stored IDs
only while crash reports are on. A bug report sent while crash reports are off uses
an ID made for that one report and not stored, and carries no PC ID. That holds
while counting is on too.

### Release configuration

The release workflow reads two variables of the `macos-release` environment, and
`electron-builder.config.cjs` embeds them in the packaged `package.json`:

| Variable | Value |
| --- | --- |
| `POSTHOG_PROJECT_KEY` | The project key (`phc_…`). It can only send events and is public once it ships |
| `POSTHOG_HOST` | `https://us.i.posthog.com` |

A personal API key (`phx_…`) can read data and must never be added. Only the
release workflow sets `DROIDEX_DISTRIBUTION_CHANNEL=release`; every other
package, and every development run, has no key and sends nothing.

### Reading the numbers

All of these are Trends on `app_active`, counting unique users:

- **Daily, weekly and monthly users**: unique, weekly active and monthly active users.
- **New installations per day**: the same event filtered on `new_install = true`.
- **Versions in use**: daily users broken down by `app_version`.

Someone who opens DROIDEX for the first time counts as one new installation,
however often they downloaded it. GitHub counts downloads per release file:

    gh api repos/droidex-anas/DROIDEX/releases --paginate

Releases up to 1.8.3 are counted in `droidex-anas/droidex-releases`. The numbers
include repeated downloads, bots, and the files Sparkle fetches for updates, so do not
present them as a number of people.

## Missing observability

Release notifications are not configured. If they are added, link the alert
channel here and update `docs/runbooks.md` with escalation steps.
