# Remote and Profile

Remote opens the full DROIDEX app in a browser on another computer, tablet or
phone, while agents, keys, history and files stay on your laptop. The browser
loads a static web client; a Cloudflare Worker forwards encrypted messages. No
account, VPN or inbound laptop port is required.

## Set up

1. Open **Settings → Connections** (or the Remote card in the sidebar) and choose
   **Set up Remote**. Once another computer is linked, it stands under **Phones and
   browsers**.
2. **Claim your username**: enter your name and a public username. The laptop
   registers the username with the relay before saving it, so a name another
   laptop owns is refused here. The official client and relay are already
   configured. To run your own, choose **Change…** next to **Relay** and enter your
   HTTPS client and WSS relay origins.
3. Turn Remote on.
4. Scan the laptop's QR with your phone, then **Allow** the phone in the dialog on
   the laptop, or in the same dialog on a phone or browser you paired earlier. It
   also waits under **Settings → Connections** with **Review**. Nothing gets in
   without **Allow**.

The QR holds a pairing link. Its fragment pins the laptop identity and carries an
invite, a secret that lets one device ask to be allowed. An invite is good for ten
minutes. There is one at a time: until it is used or runs out, everyone who asks for
an invite gets that one. The laptop keeps it in memory only, so turning Remote off or
quitting DROIDEX ends it. The browser takes it out of the address bar as it opens the
link and never stores it. A device the laptop already trusts connects without using
the invite up. A username alone shows a locked screen and asks for the laptop's
pairing link. QR generation happens locally; nothing goes to a QR service.

Under **Advanced**, choose how long the laptop trusts a device: 1 day, 7 days,
30 days, or **Ask every time**. The time counts from the last visit, so a device you keep
using never has to be linked again, and one left unused for that long is
forgotten. A browser approved with **Ask every time** may drop and return within
five minutes; after that it has to be linked again. It stays under **Connections**
until then, with **Disconnect**. If the
laptop declines a browser, the browser says so and can ask again. If you remove
or disconnect a browser, the laptop stops answering it at once; the browser
shows that it was removed and does not reconnect until it is linked and
approved again. When the laptop goes offline, paired browsers say so at once
and reconnect by themselves. A phone that comes back from the background checks
its connection at once and opens a new one if the old one died; the app stays on
screen meanwhile. A code typed or a request waiting for approval survives such a
drop for ten minutes, so locking the phone to fetch the code costs nothing. Errors that a reconnect cannot fix, such as a
changed laptop identity, stay on screen until you choose **Try again**.
Signing keys are non-extractable and stored in the browser's IndexedDB. If the
browser clears its storage, scan the laptop's QR and approve it again.

### Codes for a browser that can't scan

An authenticator is an extra, for a browser that has the pairing link but no working
invite. Scan the setup QR with an authenticator app and enter its current code. Codes
work from then on, and nothing changes if you stop before that. Remote can stay on,
and paired devices stay connected. The browser then asks for a fresh authenticator
code, and you **Allow** it as usual.

The authenticator secret is held by the laptop and your authenticator. Without an
authenticator, the laptop tells a browser with no working invite that it takes no
codes, and only a new invite helps. A laptop too old to know invites always asks for
a code.

### Approve from a trusted device

When a new browser asks to pair, the same dialog also opens on every browser
the laptop remembers. Only a remembered device (1, 7 or 30 days) can allow or
deny; a browser approved with **Ask every time** never sees it, and the laptop
refuses its decision. A waiting browser can never approve itself: until it is approved, the
laptop accepts nothing from it but its code or invite. Trust is transitive: a device you
approve from your phone with a remembered trust duration can approve others in
turn, so keep trust durations short if you lend a device out, and revoke from
the laptop.

## Use DROIDEX in a browser

After approval the browser shows the same app as the laptop window: your
projects, chats, settings and theme. Start and steer agents at any autonomy,
answer permission requests, review diffs, use Git and GitHub, and open
terminals. Everything runs on the laptop. **Open workspace** browses the
laptop's folders instead of opening a file dialog. Projects you add and chats
you rename, pin or archive appear on the laptop and in every other paired
browser right away.

The web client deploys with each release (see [releasing](releasing.md)), while
laptops update later.
When the browser and the laptop speak different Remote protocol versions, the
browser asks you to update DROIDEX on the laptop, or to reload the page, instead
of connecting. Desktop features the laptop does not know yet fail with the same
advice.

A protocol version bump (REMOTE_PROTOCOL_VERSION in
`packages/remote/src/application.ts`) therefore ships in a fixed order, which the
release pipeline keeps: the relay when its change is merged, the laptop app, then
the web client once that release is published. Deploying the client first would
show every paired browser the "update DROIDEX on your laptop" diagnostic before
that update exists.

A trusted browser has the same control as the laptop window, so approve only
browsers you own and keep trust durations short on shared machines. A few
features drive the laptop's own screen and stay there: built-in browser panes,
Design and its live previews, native file dialogs, app updates and relaunch,
and Remote pairing settings.

## Home Screen and notifications

In a paired browser, **Settings → Connections** offers **Install on Home Screen**
where the browser supports it (Chrome and Android). On iPhone and iPad, use
Safari's Share → Add to Home Screen. A Home Screen app on iOS keeps its own
storage, so it pairs once on its own: choose **Copy pairing link** in Safari
(on the laptop, **Settings → Connections → Add a phone** has the same link),
open the app, paste the link, enter an authenticator code and approve it from
the laptop or from Safari. On a laptop without an authenticator, paste a link that
carries an invite instead.

Once a remembered device turns on **Notifications**, the laptop pings it
whenever it would show a notification itself. Web Push carries only a generic
notice; the app reconnects to the laptop before displaying any details. When
the notification was about a chat, opening DROIDEX within ten minutes takes
you to that chat. Push services belong to the browser platform and do not
execute agents or store app history.

The laptop must remain on, awake and running DROIDEX with its window open, since
the browser starts from the window's projects and settings. **Keep this Mac awake**
prevents application suspension while Remote is enabled; closing the lid can
still suspend it. The laptop checks its relay connection every 30 seconds and
reconnects as soon as it wakes from sleep. If the relay refuses the laptop's key
for the username, **Connections** shows the error instead of retrying. Turning
Remote off disconnects phones immediately. **Remove** ends a device's access
immediately. **Reset pairing** disables Remote, removes all phones and
browsers and the authenticator while preserving the laptop identity
that owns the username. There is no account recovery for a lost laptop key.

## Profile

The **Profile** page, opened from the sidebar's footer, shows normalized local token
totals, an interactive daily/weekly/cumulative activity chart, streaks, cost coverage,
and harness/model rankings. A nickname is optional and stays on the laptop until you
share the page or pair a device. A sidecar worker incrementally reads supported harness histories into
the append-only `usage.sqlite` ledger, including activity created outside the
DROIDEX window. Unknown categories stay unknown instead of becoming zero. Cost
is shown only when reported or calculable and is labeled as an API-equivalent
estimate for subscription usage. Initial indexing is nonblocking and reports
its state per source; sharing stays unavailable until every source completes.
See [Local usage ledger](usage.md).

**Edit** also sets a profile photo: pick a picture, fit it in the circle, and
DROIDEX stores a 256px square (WebP, or JPEG where WebP is unavailable) on the
laptop and shows it on paired devices. The photo never appears on the public
page; only a card you save as an image includes it. A paired browser has the same
Profile page and can change the nickname and photo, but the username and
publishing stay on the laptop.

**Share → Copy link** publishes an opt-in aggregate snapshot at
`https://droidex.vercel.app/public/yourname`.
It contains your chosen name, username, aggregate activity and model/harness
names. When a harness omits counts, signed coverage flags label the affected
figures as measured minimums; completely unreported token totals stay unknown.
The headline session count covers durable top-level sessions DROIDEX has
created or resumed; harness/model ranking counts remain observed usage
sessions. “Tracked since” includes imported harness history. The snapshot
contains no prompts, workspace paths,
source paths, raw session identifiers, costs, device data or private keys.
The laptop signs it with the registered username key. The relay stores the
signed public aggregate so the link works while the laptop is offline, and the
web client verifies the signature before rendering it. Publishing and revoking
are explicit owner-signed actions tied to the exact current snapshot. While the
profile is published, the laptop keeps it current, republishing at most every
10 minutes while DROIDEX runs. Revocation stops future views but cannot erase copies or screenshots.
Because the short URL carries no key pin, public-profile authenticity trusts the
relay's username-to-owner-key registry. A compromised relay could substitute a
different public profile, but it still cannot reach the laptop or decrypt Remote
traffic; paired Remote devices pin the laptop key separately through the QR link.

Snapshots contain at most 366 activity dates and five entries per ranking. The
payload is limited to 20 KiB. The same verified data can be rendered locally as
a PNG share card without laptop access. Per-user Open Graph images still need a
dynamic image or metadata endpoint.

## Operate or self-host

Deploy the [relay](../relay/README.md) and [static client](../remote-web/README.md)
under origins you control. Set the relay's `WEB_ORIGIN` to the client's exact
origin (several are separated by commas) and the client's `VITE_REMOTE_RELAY_URL` to the relay's WSS origin.
Set `DROIDEX_REMOTE_RELAY_URL` and `DROIDEX_REMOTE_CLIENT_URL` for development;
the same addresses can be saved in Settings → Connections.

The official site keeps marketing and Remote in separate Vercel projects. Ordered
project routes on `droidex.vercel.app` proxy valid `/<username>` and
`/public/<username>` pages plus `/__droidex_remote/*` static files to
`droidex-remote.vercel.app`. Fixed marketing and infrastructure names are reserved
and cannot be claimed as usernames. The browser still sees one origin, so the
marketing deployment and Vercel account are part of the Remote client trust boundary.
Deploy Remote first, verify its stable alias, stage and test the routes, then publish
them. The marketing checkout does not need to be rebuilt for a Remote release.

Before a public launch, verify pairing, trust expiry, revocation, reconnects,
WebSocket hibernation and push delivery against the deployed Worker on a real
phone. Protect repository and hosting accounts with 2FA. A compromised relay
sees ciphertext and traffic metadata; compromised web-host JavaScript can read
the browser view. Self-hosting gives you control of both deployments.

The relay retains the public handle owner key, short-lived challenges, bounded
socket routing metadata and an opt-in signed public aggregate. It persists no
private messages, ciphertext or offline queue. Forwarding performs no durable
writes. Frames are capped at 64 KiB, browsers at 240 frames/1 MiB per second once
approved and 20 frames/64 KiB before that, connection attempts at 20 per IP/minute and public profile reads at 120 per
IP/minute at each edge. Sockets that are neither the laptop nor an authorized
browser share a pool of 16 at the relay and on the laptop; a new one evicts the
oldest, so a flood can slow pairing but cannot lock out the laptop or its
trusted browsers. The desktop allows eight authorized browsers at once and
additionally bounds each browser's bridge sockets, terminals, in-flight calls
and encryption queue. Five incorrect authenticator codes lock pairing by code
for fifteen minutes; trusted browsers still unlock and an invite still works. Used
time steps, including the code that finished setup, cannot be replayed.

Desktop keys, authenticator and trusted devices are encrypted with the operating
system keychain in `remote-access.bin` under the Electron profile. An unavailable
or insecure keychain blocks setup. Corrupt state fails visibly; restore that file
from a trusted backup. Removing it deliberately abandons the registry ownership
key, so choose a new username rather than silently attempting recovery.
