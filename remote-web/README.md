# DROIDEX Remote web client

The web client pairs a browser with a laptop, then runs the DROIDEX renderer from `../src`
over an encrypted tunnel. `remoteDesktopApi.ts` stands in for the Electron preload, so the
app works as it does in the desktop window while agents, files, authenticator verification
and device trust stay on the laptop. It also serves public profiles. It requires a running
DROIDEX app and the separate relay in `../relay`.

## Develop and build

Use the repository's installed dependencies; the client has no separate dependency tree.

```sh
VITE_REMOTE_RELAY_URL=wss://your-relay.workers.dev npm run remote:dev
npm run remote:typecheck
VITE_REMOTE_RELAY_URL=wss://your-relay.workers.dev npm run remote:build
```

`npm run remote:preview` is the way to use a work in progress on a real phone. It
serves the production build, rebuilds it when a file changes, and prints how to
give it an address that stays the same. Put that address in **Settings → Remote →
Self-host Remote** on the laptop and allow it in the relay's `WEB_ORIGIN`. The dev server sends hundreds of separate
modules, which is slow through a tunnel, and a quick tunnel changes its address
on every run, which makes each run a new browser that needs a new code.

`npm run remote:deploy` publishes the client. A release does it by itself; see
[releasing](../docs/releasing.md#4-the-phone-app).

Development runs on port 1421. A local relay can use `ws://127.0.0.1:<port>`.
Production requires HTTPS for the client and WSS for the relay.

## Vercel or self-hosting

The official client is deployed as the separate `droidex-remote` Vercel project. The build
uses the production relay by default; set `VITE_REMOTE_RELAY_URL` only for another relay.
The bundle owns the `/__droidex_remote/` namespace so its assets cannot collide with the
marketing app that owns `droidex.vercel.app`.

The `droidex` Vercel project composes the two deployments with ordered project routes:

1. `/__droidex_remote/sw.js`, hashed assets, then other namespaced files go to
   `https://droidex-remote.vercel.app`.
2. `/public/<username>` and `/<username>` go to the same Remote deployment.
3. Product routes such as `/classic`, `/projects`, and `/public` stay with marketing.

Keep the service worker uncached with `Service-Worker-Allowed: /`. Cache only hashed files
under `/__droidex_remote/assets/`. Stage and test project-route changes before publishing;
the marketing homepage and its fixed routes must return the same deployment throughout.
Handles use the shared `HANDLE_PATTERN`, which reserves product and infrastructure routes.

For another static host, serve `remote-web/dist` over HTTPS, route application paths to
`index.html`, and copy the security headers from `vercel.json`. Preserve the
`/__droidex_remote/` paths or change Vite's base and the manifest together. Serve the worker
without caching. Restrict CSP `connect-src` to your configured relay origin when deploying.
Secure the source repository and deployment account with two-factor authentication;
code served by the web host has access to the decrypted browser view.

## Pair and use

1. Open DROIDEX **Settings → Remote**, then enter your name and username. The official
   client and relay are preconfigured; custom addresses live under **Advanced →
   Self-host Remote**.
2. Set up the authenticator on the laptop and verify its current code to enable Remote.
   The laptop claims the username before displaying the authenticator QR.
3. Scan the code under **Your link** with the phone camera, or open the link itself, enter a fresh authenticator code,
   and approve the browser on the laptop. The pairing URL fragment pins the laptop identity;
   a username alone cannot pair a new browser. The laptop chooses its trust expiry.
   Browser signing keys are non-extractable and persist in IndexedDB.
4. Use DROIDEX as on the laptop. A trusted browser has the same control as the laptop
   window. Keep the laptop awake with its DROIDEX window open.

On iPhone, use Share → Add to Home Screen to enable Web Push. The Home Screen app has its
own storage: paste the pairing link (Settings → Remote → **Copy pairing link** in Safari)
into its welcome screen and approve it once. On a remembered device, turn on
**Notifications**. They contain generic text; opening one reconnects to the laptop before
showing anything, then opens the chat the laptop notified about. A remembered device can
also approve other new devices. Browser storage can be
cleared by the browser or the user; scan the laptop QR code again to recover.

**Forget browser** deletes this browser's device key and the profile it remembered for the
gate screens. To revoke remote access immediately,
remove the device in DROIDEX or turn remote access off on the laptop.

## Shared profiles

The Profile page's **Share** publishes an opt-in
`https://droidex.vercel.app/public/<username>` aggregate snapshot. Public
profiles show normalized local token activity, DROIDEX session count, streaks, and
harness/model rankings. They contain no prompts, source paths, raw session identifiers,
workspace paths, device data, cost data, or the owner's profile photo. Signed coverage flags distinguish unknown,
complete and measured-minimum token figures. The relay stores the signed public aggregate;
the browser verifies the bounded v3 payload and username-owner signature before rendering.
The owner can update or revoke the exact current snapshot. Revocation prevents future views
but cannot erase copies or screenshots. Snapshots include at most 366 activity dates and
five entries per ranking, with a 20 KiB payload limit. A share-card UI can render the
verified data to PNG locally; rich social previews need a dynamic image or metadata
endpoint. See [`docs/usage.md`](../docs/usage.md) for ledger and privacy boundaries.

Before publishing, verify pairing, reconnects, device revocation and push delivery on a
real phone against the deployed relay. Local builds and automated checks cover only the
local implementation.
