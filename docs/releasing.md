# Releasing DROIDEX

This is the team checklist for publishing a desktop DROIDEX release for macOS,
Windows, and Linux. The source repository is public. Installers and update files remain isolated in the public
[`droidex-releases`](https://github.com/droidex-anas/droidex-releases)
repository so the app consumes only verified release assets, including generated
Sparkle deltas, never source archives.

## Before you start

- Use Node.js 22 on the Mac used to prepare the release. Native packaging runs
  on GitHub-hosted macOS, Windows, and Linux runners.
- Work from a clean commit already pushed to the release integration branch.
- Pick a new version. Published releases are immutable, so never reuse a
  version or replace an existing asset.
- Confirm the protected Sentry DSN is available without printing it.
- Confirm the Sparkle signing key is available as `SPARKLE_PRIVATE_KEY` in the
  protected GitHub environment. For an approved manual release, keep it in the
  release Mac's Keychain. Never commit or paste the private key into a terminal
  log.

## 1. Prepare the version

Create a small release branch from the current release integration branch, then
update the version. The version below is an example; always choose the actual
next version:

```bash
RELEASE_BASE_BRANCH="${RELEASE_BASE_BRANCH:-integration/cross-platform-release-pipeline}"
git switch "$RELEASE_BASE_BRANCH"
git pull --ff-only
git switch -c release/v1.0.2
npm version 1.0.2 --no-git-tag-version
npm run docs:generate
```

Run the complete release checks:

```bash
npm run format:check
npm run docs:check
npm run typecheck
npm run sidecar:typecheck
npm run electron:check
npm run test
npm --prefix sidecar run test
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

Commit the version and generated documentation, open a PR, and merge it into the
release integration branch. Build the release from a fresh, clean checkout of
that exact integration commit. Do not release an unmerged feature branch.

## 2. Start the automated release

After the version PR is merged and the integration branch is green, tag that
exact commit. The tag must be `v` followed by the version in `package.json`:

```bash
RELEASE_BASE_BRANCH="${RELEASE_BASE_BRANCH:-integration/cross-platform-release-pipeline}"
git switch "$RELEASE_BASE_BRANCH"
git pull --ff-only
test "$(node -p "require('./package.json').version")" = "1.0.2"
git tag -a v1.0.2 -m "DROIDEX v1.0.2"
git push origin v1.0.2
```

Pushing the tag starts `.github/workflows/release-desktop.yml`. The protected
`macos-release` environment must contain `SENTRY_DSN`, `SPARKLE_PRIVATE_KEY`,
`DROIDEX_RELEASE_TOKEN`, `DATADOG_APPLICATION_ID`, and
`DATADOG_CLIENT_TOKEN` as secrets, plus `DATADOG_SITE` as a variable. Because
Windows and Linux also use that protected environment, they receive the same
values without a second trust boundary. `RELEASE_BASE_BRANCH` may be set as a
repository variable when the release line moves; it defaults to
`integration/cross-platform-release-pipeline`, and the tagging commands below
use the same value when it is exported locally.

The workflow reruns the release gates once, then builds in parallel on native
macOS, Windows, and Linux runners. It creates Intel and Apple silicon macOS
packages, a Windows x64 NSIS installer, and a Linux x64 AppImage; verifies each
package's update metadata, native modules, Canvas runtime, SQLite schema, and
sidecar startup; generates one cross-platform `SHA256SUMS`; creates a public
draft; compares every uploaded SHA-256 digest; publishes the immutable release;
and verifies GitHub's asset attestations. A normal merge runs CI but does not
publish a release.

## 3. What the pipeline publishes

The website build requires a stable self-signed certificate and its pinned
public SHA-256 fingerprint. An ad-hoc release requires an explicit opt-in.
Neither is notarized or requires an Apple Developer Program subscription.
Users still approve the first macOS launch in Privacy & Security; Sparkle EdDSA
signing stays unchanged. Windows builds are unsigned unless optional
`WIN_CSC_LINK` and `WIN_CSC_KEY_PASSWORD` repository secrets contain a Windows
code-signing certificate; unsigned installers can show a SmartScreen warning.
Linux AppImages are not signed by this pipeline.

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
Free releases keep hardened runtime off and retain the Electron and microphone
entitlements. No Apple notarization is attempted.

Missing or incomplete signing secrets block publication. Only set repository
variable `DROIDEX_ALLOW_AD_HOC_RELEASE=true` when deliberately publishing an
ad-hoc release without complete signing secrets; remove it afterward. The job
summary records the selected signing mode and warns that ad-hoc updates may
require macOS permissions again. Manual ad-hoc verification requires the same
explicit environment variable. Invalid complete credentials never fall back.

Users re-grant macOS permissions once after installing the first self-signed
build. Later updates retain the certificate-based identity; replacing the
certificate or reverting to ad-hoc signing changes it again. Self-signing does
not remove Gatekeeper's first-launch approval. Before the first signed release,
update the public releases README to disclose `self-signed` and `not notarized`;
the publish job checks that the repository remains limited to public documentation.

The automated workflow executes the equivalent of these local commands:

```bash
# CI exports CSC_KEYCHAIN and DROIDEX_SELF_SIGNED_IDENTITY after checking the pin.
# Manual verification also requires DROIDEX_SIGNING_CERT_SHA256 from the repository variable.
DROIDEX_UNSIGNED_RELEASE_BUILD=1 npm run dist:mac
# Native Windows/Linux runners instead run: npm run dist:win / npm run dist:linux

# The last three published ZIPs, one directory per tag, as Sparkle delta bases.
for tag in $(gh release list --repo droidex-anas/droidex-releases \
  --exclude-drafts --exclude-pre-releases --limit 3 --json tagName --jq '.[].tagName'); do
  gh release download "$tag" --repo droidex-anas/droidex-releases \
    --pattern 'droidex-*.zip' --dir "release/previous/$tag"
done
SPARKLE_PREVIOUS_RELEASES_DIR=release/previous npm run sparkle:appcast -- release
npm run release:verify:mac -- release
# On the native desktop runners:
npm run release:verify:desktop -- release win32
npm run release:verify:desktop -- release linux
```

Every command must pass. The platform verifiers check app versions, updater
metadata, Sparkle feeds and EdDSA signatures on macOS, packaged native modules,
the Canvas compiler runtime, sidecar startup, and the canonical SQLite schema.
The publish job checks both repository identities and visibility, release
immutability, asset completeness, and checksums.

It uploads these files to `droidex-anas/droidex-releases`, plus one Sparkle
delta per macOS architecture for each of the last three releases:

```text
droidex-arm64.dmg
droidex-arm64.zip
droidex-x64.dmg
droidex-x64.zip
appcast-arm64.xml
appcast-x64.xml
droidex-windows-x64.exe
droidex-windows-x64.exe.blockmap
latest.yml
droidex-linux-x64.AppImage
latest-linux.yml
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
so a release can have fewer than three. The deltas need no extra secret or
hosting: they sit in the same release as the ZIP they replace.

Do not upload app directories, source maps, certificates, environment files, or
source archives. The Windows blockmap and `latest.yml`, and Linux
`latest-linux.yml`, are required electron-updater assets; macOS continues to use
Sparkle appcasts and must not publish `latest-mac.yml`.

The permanent website download links are:

- Apple silicon:
  `https://github.com/droidex-anas/droidex-releases/releases/latest/download/droidex-arm64.dmg`
- Intel:
  `https://github.com/droidex-anas/droidex-releases/releases/latest/download/droidex-x64.dmg`
- Windows:
  `https://github.com/droidex-anas/droidex-releases/releases/latest/download/droidex-windows-x64.exe`
- Linux:
  `https://github.com/droidex-anas/droidex-releases/releases/latest/download/droidex-linux-x64.AppImage`
- Release page:
  `https://github.com/droidex-anas/droidex-releases/releases/latest`

Those URLs do not change between versions.

## 4. Manual recovery path

Use this only if the tag workflow cannot run and the release owner has approved
a manual publication. Manual recovery requires the same native-runner artifacts:
build and verify macOS on a Mac, Windows on Windows, and Linux on Linux, collect
the verified files in one `release` directory, write one `SHA256SUMS` over every
asset, then create the draft from the clean source checkout:

```bash
DROIDEX_VERSION=1.0.2
RELEASE_REPOSITORY=droidex-anas/droidex-releases

(cd release && sha256sum * > SHA256SUMS)

gh release create "v$DROIDEX_VERSION" \
  --repo "$RELEASE_REPOSITORY" \
  --target main \
  --title "DROIDEX v$DROIDEX_VERSION" \
  --notes "DROIDEX v$DROIDEX_VERSION for macOS, Windows, and Linux." \
  --draft

# A release can have no deltas; let an unmatched release/*.delta expand to nothing.
shopt -s nullglob # zsh: setopt null_glob

gh release upload "v$DROIDEX_VERSION" \
  release/droidex-arm64.dmg \
  release/droidex-arm64.zip \
  release/droidex-x64.dmg \
  release/droidex-x64.zip \
  release/appcast-arm64.xml \
  release/appcast-x64.xml \
  release/droidex-windows-x64.exe \
  release/droidex-windows-x64.exe.blockmap \
  release/latest.yml \
  release/droidex-linux-x64.AppImage \
  release/latest-linux.yml \
  release/*.delta \
  release/SHA256SUMS \
  --repo "$RELEASE_REPOSITORY"
```

Compare every draft asset's GitHub SHA-256 digest with the local file before
publishing. Confirm the public README still describes the real install and
update behavior. A mismatch must stop publication:

```bash
test "$(gh release view "v$DROIDEX_VERSION" \
  --repo "$RELEASE_REPOSITORY" \
  --json assets --jq '.assets | length')" = "$(( $(wc -l < release/SHA256SUMS) + 1 ))"

for asset in \
  release/droidex-arm64.dmg \
  release/droidex-arm64.zip \
  release/droidex-x64.dmg \
  release/droidex-x64.zip \
  release/appcast-arm64.xml \
  release/appcast-x64.xml \
  release/droidex-windows-x64.exe \
  release/droidex-windows-x64.exe.blockmap \
  release/latest.yml \
  release/droidex-linux-x64.AppImage \
  release/latest-linux.yml \
  release/*.delta \
  release/SHA256SUMS; do
  name="${asset##*/}"
  local_digest="$(shasum -a 256 "$asset" | awk '{print $1}')"
  remote_digest="$(gh release view "v$DROIDEX_VERSION" \
    --repo "$RELEASE_REPOSITORY" \
    --json assets \
    --jq '.assets[] | select(.name == "'"$name"'") | .digest')"
  test "sha256:$local_digest" = "$remote_digest"
done
```

Only then publish and verify the draft:

```bash
gh release edit "v$DROIDEX_VERSION" --repo "$RELEASE_REPOSITORY" --draft=false
gh release verify "v$DROIDEX_VERSION" --repo "$RELEASE_REPOSITORY"

for asset in \
  release/droidex-arm64.dmg \
  release/droidex-arm64.zip \
  release/droidex-x64.dmg \
  release/droidex-x64.zip \
  release/appcast-arm64.xml \
  release/appcast-x64.xml \
  release/droidex-windows-x64.exe \
  release/droidex-windows-x64.exe.blockmap \
  release/latest.yml \
  release/droidex-linux-x64.AppImage \
  release/latest-linux.yml \
  release/*.delta \
  release/SHA256SUMS; do
  gh release verify-asset "v$DROIDEX_VERSION" "$asset" \
    --repo "$RELEASE_REPOSITORY"
done
```

## 5. Prove the update works

Release work is not complete until the public files work end to end:

1. Install the previous public version on a clean test account.
2. Use **DROIDEX → Check for Updates…**.
3. Confirm Sparkle finds the new architecture-matched version on macOS.
4. Approve the download, then choose **Install and Relaunch**. When the
   previous version has a delta, the download should be far smaller than the
   ZIP.
5. Confirm the installed app reports the new version. Repeat the install,
   update-check, launch, and session-start checks on Windows and Linux; their
   updates use electron-updater rather than Sparkle.
6. Confirm the Sidebar update icon is absent when the installed version is
   current.
7. Launch a session and submit a private test feedback report. Record its
   `RPT-…` ID without copying private report contents into GitHub.

If a published release is bad, do not replace its assets. Fix the problem and
publish a higher patch version.

## Future Developer ID releases

When the project joins the Apple Developer Program, update the one canonical
`.github/workflows/release-desktop.yml` publisher to use `DROIDEX_RELEASE_BUILD=1`,
Developer ID credentials, notarization, and electron-updater metadata. Before
tagging, run `npm run release:preflight`; then create and push the annotated
`v<package-version>` tag from the merged release integration branch. That future path publishes
`latest-mac.yml` and blockmaps instead of Sparkle appcasts. Do not run both
distribution paths for one release.

## Public source repository controls

Repository visibility is part of the release contract. Keep the source
repository public and the artifact-only `droidex-releases` repository public;
the publish job fails if either changes unexpectedly. A public repository exposes
its tracked files, Git history, issues, pull requests, Actions metadata, and
source archives, so none may contain credentials, private reports, privileged
server logic, or unpublished source maps.

Before every release, keep secret scanning and CodeQL green, review generated
security findings, and confirm the packaged artifacts contain no source-repo
URLs, machine paths, environment files, source maps, or credentials. Keep Sentry
reports and release secrets in their private services. The application must use
only the signed appcasts and archives from `droidex-releases`; GitHub source
archives are never update payloads.

For detailed release controls, failure recovery, permissions, diagnostics, and
the paid signing path, see
[`deployment-observability.md`](deployment-observability.md) and
[`runbooks.md`](runbooks.md).
