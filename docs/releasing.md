# Releasing DROIDEX

This is the team checklist for publishing a DROIDEX macOS release. Installers and
update files are published as GitHub releases of this repository. The app reads
its update feed from `releases/latest` here, so publish nothing but app releases.

Every release is also copied to
[`droidex-releases`](https://github.com/droidex-anas/droidex-releases). Installs up
to 1.8.3 read their update feed there, so keep that repository and its releases:
without them those installs never update again.

## Before you start

- Use Node.js 22 on a Mac.
- Work from a clean commit already pushed to `main`.
- Pick a new version. Published releases are immutable, so never reuse a
  version or replace an existing asset.
- Confirm immutable releases are on in both repositories (**Settings → General →
  Releases**). The workflow withdraws a release that comes out mutable.
- Confirm the protected Sentry DSN is available without printing it.
- Confirm the Sparkle signing key is available as `SPARKLE_PRIVATE_KEY` in the
  protected GitHub environment. For an approved manual release, keep it in the
  release Mac's Keychain. Never commit or paste the private key into a terminal
  log.

## 1. Prepare the version

Create a small release branch from current `main`, then update the version. The
version below is an example; always choose the actual next version:

```bash
git switch main
git pull --ff-only
git switch -c release/v1.0.2
npm version 1.0.2 --no-git-tag-version
npm run docs:generate
```

Write the version's notes in `docs/releases/`. The app shows that file as its
release notes, so open each bullet with a bold phrase ending in a period: under
**What's new** those phrases become the titles.

Run the complete release checks:

```bash
npm run format:check
npm run docs:check
npm run typecheck
npm run sidecar:typecheck
npm run electron:check
npm run test:all
npm run quality:file-size
npm run quality:tech-debt
npm run quality:boundaries
npm run quality:deps
npm run quality:deadcode
npm run quality:duplicates
npm run security:audit-report
npm run build
npm run quality:bundle-budgets
npm run quality:perf-gates
```

Attach the latest `reports/perf/compare.md` (from `npm run perf:report`) so the
release has a labelled A/B vs candidate-only performance snapshot. Do not treat
candidate-only sidecar numbers as improvements over `origin/main`.

Commit the version and generated documentation, open a PR, and merge it into
`main`. Build the release from a fresh, clean checkout of that exact `main`
commit. Do not release an unmerged feature branch.

## 2. Start the automated release

After the version PR is merged and `main` is green, tag that exact commit. The
tag must be `v` followed by the version in `package.json`. The preflight, run with
your own GitHub login, also reads the settings that the workflow cannot:

```bash
git switch main
git pull --ff-only
test "$(node -p "require('./package.json').version")" = "1.0.2"
DROIDEX_SELF_SIGNED_IDENTITY='DROIDEX Self-Signed' \
  npm run release:preflight:unsigned -- --before-build
git tag -a v1.0.2 -m "DROIDEX v1.0.2"
git push origin v1.0.2
```

Pushing the tag starts `.github/workflows/release-macos.yml`. The protected
`macos-release` environment must contain `SENTRY_DSN`, `SPARKLE_PRIVATE_KEY`,
and `DROIDEX_RELEASE_TOKEN`.

The workflow runs two things side by side: the CI checks on the tagged commit,
and one Mac that runs the test suites, builds the Intel and Apple silicon
packages, signs the Sparkle feeds and verifies the packages. When both pass, it
rechecks the package checksums and runs `tools/publish-release.sh`, which creates a
draft, compares every uploaded SHA-256 digest, publishes the immutable release, and
verifies GitHub's asset attestations. It does this in this repository with the
workflow's own token, then in the mirror with `DROIDEX_RELEASE_TOKEN`. A normal
merge to `main` runs CI but does not publish a release.

The mirror comes second because both repositories serve the same signed feed, and
its download links point here. If only **Mirror for installs up to 1.8.3** fails,
the release is out but those installs cannot see it: use **Re-run failed jobs**.
The phone app deploys once the whole run is green.

## 3. What the pipeline publishes

The website build requires a stable self-signed certificate and its pinned
public SHA-256 fingerprint. An ad-hoc release requires an explicit opt-in.
Neither is notarized or requires an Apple Developer Program subscription.
Users still approve the first launch in Privacy & Security; Sparkle EdDSA
signing stays unchanged.

### One-time free signing setup

Run this once locally, choosing a new directory outside the checkout:

```bash
bash tools/create-self-signed-signing-cert.sh /secure/path/droidex-signing
```

The script creates a 10-year RSA certificate named `DROIDEX Self-Signed` with
the code-signing extended key usage, prompts for a nonempty export password,
and writes `droidex-signing.p12`, `droidex-signing.p12.base64`, and `password`
with mode `0600` in a mode `0700` directory, plus the public `certificate.pem`
and `certificate.sha256`. It never prints credentials, uploads anything, or
changes your Keychain. Run the exact `gh secret set ... < file` commands it
prints from the source checkout to set these secrets in the protected
`macos-release` environment:

- `DROIDEX_SIGNING_CERT_P12_BASE64`: stdin from `droidex-signing.p12.base64`.
- `DROIDEX_SIGNING_CERT_PASSWORD`: stdin from `password`.

The script also prints the public fingerprint, which is safe to commit, and
the command to pin it in repository variable `DROIDEX_SIGNING_CERT_SHA256`.
Use that variable as the release pin: exactly 64 lowercase hex digits, without
colons, hashing the DER certificate. For an existing signing certificate,
derive the pin from its backed-up public `certificate.pem`; do not regenerate it:

```bash
openssl x509 -in /secure/path/droidex-signing/certificate.pem -outform DER |
  shasum -a 256 | awk '{print $1}' > /secure/path/droidex-signing/certificate.sha256
gh variable set DROIDEX_SIGNING_CERT_SHA256 < /secure/path/droidex-signing/certificate.sha256
```

A local packaged build uses the same certificate when it is in your Keychain and
trusted for code signing, and `DROIDEX_SELF_SIGNED_IDENTITY='DROIDEX Self-Signed'`
is set. Without it a local build is ad-hoc signed: macOS forgets its permissions
at the next build, and it never touches the entries of an installed release.

Keep all credential files outside the checkout. After uploading, remove the
base64 and plaintext password files.

Back up the .p12 and password securely and reuse them for every release. CI
imports it into a temporary Keychain and trusts it only for code signing on
the disposable runner. The build uses `DROIDEX_SELF_SIGNED_IDENTITY` and
`CSC_KEYCHAIN`. CI checks the imported certificate against the pin before
trusting it. Verification checks the signing leaf of every staged, ZIP, and DMG
app against the same pin and requires the designated requirement to bind
`app.droidex` to that leaf. A missing or invalid pin, replacement certificate,
or invalid configured credentials fails the job. Restore the original
certificate rather than changing the pin to make a failed release pass.
Every release, free ones included, runs with the hardened runtime and keeps the
Electron, microphone and Apple Events entitlements. No Apple notarization is
attempted.

Missing or incomplete signing secrets block publication. Only set repository
variable `DROIDEX_ALLOW_AD_HOC_RELEASE=true` when deliberately publishing an
ad-hoc release without complete signing secrets; remove it afterward. The job
summary records the selected signing mode and warns that ad-hoc updates may
require macOS permissions again. Manual ad-hoc verification requires the same
explicit environment variable. Invalid complete credentials never fall back.

macOS saves the app's designated requirement with each permission a user grants
and checks every later build against it. Releases before 1.4.0 were ad-hoc
signed, so entries saved then match one old build only: the switch in System
Settings stays on while the permission does nothing. On its first launch a
self-signed build removes DROIDEX's own entries that do not work, and Settings >
Computer use asks for them again. Later updates keep every grant. Verification
unpacks the previous releases downloaded for the Sparkle deltas and fails if
their designated requirement differs from the new one, or if there is none to
compare with; replacing the certificate
or reverting to ad-hoc signing changes it. Self-signing does
not remove Gatekeeper's first-launch approval. The README must disclose
`self-signed` and `not notarized`; the preflight checks it.

The automated workflow executes the equivalent of these local commands:

```bash
# CI exports CSC_KEYCHAIN and DROIDEX_SELF_SIGNED_IDENTITY after checking the pin.
# Manual verification also requires DROIDEX_SIGNING_CERT_SHA256 from the repository variable.
DROIDEX_UNSIGNED_RELEASE_BUILD=1 npm run dist:mac

# The last three published ZIPs, one directory per tag, as Sparkle delta bases.
# The mirror has every release; this repository has none before 1.8.3.
for tag in $(gh release list --repo droidex-anas/droidex-releases \
  --exclude-drafts --exclude-pre-releases --limit 3 --json tagName --jq '.[].tagName'); do
  gh release download "$tag" --repo droidex-anas/droidex-releases \
    --pattern 'droidex-*.zip' --dir "release/previous/$tag"
done
export SPARKLE_PREVIOUS_RELEASES_DIR=release/previous
npm run sparkle:appcast -- release
npm run release:verify:mac -- release --write-checksums
npm run release:preflight:unsigned
```

Every command must pass. The preflight verifies the visibility of both
repositories, app versions, architecture-specific Sparkle feeds, EdDSA signatures,
checksums, packaged native modules, and SQLite runtime.

A failed CI check blocks publishing. If GitHub has no Mac free, the packaging job
ends as cancelled after about 15 minutes. Use **Re-run failed jobs** to recover:
finished checks and packages are kept.

It uploads these seven files to both repositories, plus one Sparkle delta per
architecture for each of the last three releases:

```text
droidex-arm64.dmg
droidex-arm64.zip
droidex-x64.dmg
droidex-x64.zip
appcast-arm64.xml
appcast-x64.xml
SHA256SUMS
DROIDEX<new>-<old>-arm64.delta
DROIDEX<new>-<old>-x64.delta
```

Deltas are binary patches from an older app bundle to the new one, so users
updating from one of those three versions download only the changed bytes.
Each delta is EdDSA-signed with the same Sparkle key as the ZIP, and Sparkle
checks the before and after bundle hashes when it applies one. A user further
behind, or whose installed bundle was modified, falls back to the full ZIP.
`generate_appcast` drops a delta that is not meaningfully smaller than the ZIP,
so a release can have fewer than three. A release that changes Electron has none:
comparing two builds of its framework takes too long. The deltas need no extra secret or
hosting: they sit in the same release as the ZIP they replace.

Do not upload blockmaps, `latest-mac.yml`, app directories, source maps,
certificates, environment files, or source archives for the current
Sparkle release path.

The permanent website download links are:

- Apple silicon:
  `https://github.com/droidex-anas/DROIDEX/releases/latest/download/droidex-arm64.dmg`
- Intel:
  `https://github.com/droidex-anas/DROIDEX/releases/latest/download/droidex-x64.dmg`
- Release page:
  `https://github.com/droidex-anas/DROIDEX/releases/latest`

Those URLs do not change between versions.

## 4. The phone app

The phone runs the desktop's own interface in a browser, so there is no second
app to build. `.github/workflows/deploy-remote.yml` ships it:

| What | When it deploys | By hand |
| --- | --- | --- |
| Browser client | A release was published, from the same commit | `npm run remote:deploy` |
| Relay | A change to code the relay runs reached `main` | `npm run relay:deploy` |

The client goes with releases rather than every merge because it must speak the
bridge version of the laptops it connects to. To send an interface fix to phones
between releases, run the workflow by hand (**Actions → Deploy Remote**, target
`client`); that is safe as long as `BRIDGE_PROTOCOL_VERSION` has not changed since
the last release.

Set it up once: create the GitHub environment `remote-production`, limited to
`main`, with the secrets `VERCEL_TOKEN`, `VERCEL_ORG_ID`, `VERCEL_PROJECT_ID` (the
`droidex-remote` project) and `CLOUDFLARE_API_TOKEN`. Until then the workflow
fails at its first step and names what is missing. After adding them, run it once
by hand with target `both`.

`tests/integration/phone.spec.ts` opens the main screens at phone sizes on every
pull request, so a desktop change that breaks the phone fails CI.

## 5. Manual recovery path

Use this only if the tag workflow cannot run and the release owner has approved
a manual publication. Work from a clean checkout of `main` at the tagged commit,
with the tag pushed. Build and pass the unsigned preflight, and confirm the README
still describes the real install and update behavior. Then publish here first and to
the mirror second:

```bash
bash tools/publish-release.sh droidex-anas/DROIDEX
```

```bash
bash tools/publish-release.sh droidex-anas/droidex-releases
```

The script stops on any file that differs from the local one, removes its own
draft if it fails, and can be run again: a release that is already public is only
verified.

## 6. Prove the update works

Release work is not complete until the public files work end to end:

1. Install the previous public version on a clean test account.
2. Use **DROIDEX → Check for Updates…**.
3. Confirm Sparkle finds the new architecture-matched version.
4. Follow the percentage above the profile in the sidebar (choose **Download**
   first if it is offered), then choose **Restart to update**. DROIDEX should
   close and reopen by itself.
   The installed version runs the update, so 1.8.1 and earlier still show
   Sparkle's own window instead.
   When the previous version has a delta, the download should be far smaller
   than the ZIP.
5. Confirm the installed app reports the new version.
6. Confirm the sidebar update line is absent when the installed version is
   current.
7. Launch a session and submit a private test feedback report. Record its
   `RPT-…` ID without copying private report contents into GitHub.

If a published release is bad, do not replace its assets. Fix the problem and
publish a higher patch version.

## Future Developer ID releases

When the project joins the Apple Developer Program, update the one canonical
`.github/workflows/release-macos.yml` publisher to use `DROIDEX_RELEASE_BUILD=1`,
Developer ID credentials, notarization, and electron-updater metadata. Before
tagging, run `APPLE_TEAM_ID=<team> npm run release:preflight`; then create and push the annotated
`v<package-version>` tag from merged `main`. That future path publishes
`latest-mac.yml` and blockmaps instead of Sparkle appcasts. Do not run both
distribution paths for one release.

## Public source repository controls

Repository visibility is part of the release contract. Keep this repository and
the artifact-only `droidex-releases` mirror public; the preflight fails if either
changes unexpectedly. A public repository exposes
its tracked files, Git history, issues, pull requests, Actions metadata, and
source archives, so none may contain credentials, private reports, privileged
server logic, or unpublished source maps.

Before every release, keep secret scanning and CodeQL green, review generated
security findings, and confirm the packaged artifacts contain no machine paths,
environment files, source maps, or credentials. Keep Sentry
reports and release secrets in their private services. The application must use
only the signed appcasts and archives attached to a release; the source archives
that GitHub adds to it are never update payloads.

For detailed release controls, failure recovery, permissions, diagnostics, and
the paid signing path, see
[`deployment-observability.md`](deployment-observability.md) and
[`runbooks.md`](runbooks.md).
