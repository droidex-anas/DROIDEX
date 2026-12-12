# Local Alt profiles (private experiment)

This is an opt-in local experiment for chats DROIDEX starts with `session_start`. It is not a
public account-switching feature and has no Settings control or release notice.
Factory's own desktop app and ordinary CLI login remain independent of it.

## Enable locally

Each Alt profile is one extra Factory login with its own subscription quota:

| Profile | Label | Sign-in command | Default home | Override |
| --- | --- | --- | --- | --- |
| `alt` | Alt | `droid-alt` | `~/.droid-alt-home` | `DROIDEX_ALT_HOME` |
| `alt2` | Alt 2 | `droid-alt2` | `~/.droid-alt2-home` | `DROIDEX_ALT2_HOME` |

The sign-in command is your own script that runs Droid with `HOME` pointing at
the profile's home, for example:

```sh
#!/bin/sh
exec env HOME="$HOME/.droid-alt2-home" droid "$@"
```

Run it once and sign in with that account. When the home's `.factory` holds
the login, DROIDEX enables the profile by itself, including when it is opened
from the Dock. For another directory, start DROIDEX with its absolute path,
which takes precedence:

```bash
DROIDEX_ALT_HOME="$HOME/.droid-alt-home" DROIDEX_ALT2_HOME="$HOME/.droid-alt2-home" npm run electron
```

For a second development instance, also set a separate `DROIDEX_USER_DATA_DIR`
and `ELECTRON_START_URL` as described in the architecture runbook. The experiment
uses the same resolved Droid executable as Main, with the Alt process's `HOME`
pointing at the profile's directory. It does not execute a shell alias or copy
credentials. Each directory must contain its own `.factory` login; sharing
Main's or another Alt profile's login directory or auth files is refused. Keep
these directories stable while their conversations exist.

## Start a chat on Alt

Ask a Main chat to start the work on a profile, or to spread work across them.
With local opt-in, `session_start` advertises an optional `profile` argument
listing `main` and each signed-in Alt profile:

```json
{
  "title": "Implement settings",
  "prompt": "Implement the agreed settings change and report the checks.",
  "profile": "alt2"
}
```

The asking chat stays on Main. An omitted profile inherits the asking Droid
chat's profile; `"main"` explicitly selects Main. Other harnesses refuse a
Factory profile. An Alt profile requires an exact model ID available to that
login, or inherits the asking chat's model ID when omitted. A model missing from
the profile fails before the first task runs. Model availability comes from the
profile's own session initialization; it never replaces Main's model catalog.

The started chat appears in the sidebar and continues there with the normal
composer; follow-ups stay on its profile. The account choice remains a
tool-only experiment; there is no account picker in the normal new-chat flow.

## What stays attached to the chat

Follow-ups, runtime release, reopen, forks, compaction and native Droid children
keep the selected profile. The sidebar row and the chat composer show **Alt** or
**Alt 2**.

Alt processes never receive Main's configured or inherited `FACTORY_API_KEY`.
Usage limits fail on the affected chat. An Alt profile's `/usage` panel
deliberately shows no numeric quota: use `/limits` in `droid-alt` or
`droid-alt2` to inspect that subscription. Main's meters are never presented as
an Alt profile's.

Alt never breaks Main. An Alt transcript whose ID matches a Main chat, or a chat
of an earlier Alt profile, is ignored, including when the file watcher reports
a change to it. A relative `DROIDEX_ALT_HOME` or `DROIDEX_ALT2_HOME` disables
that profile instead of failing Main history: `session_start` stops offering it,
and reopening one of its chats fails with the reason.

Without a signed-in default home or an override, the profile is hidden and its
execution is disabled. Saved Alt bindings remain in canonical history; reopening
one fails with local activation instructions rather than opening it under Main.
There is no quota rotation, cross-account provider-session migration or silent
Main fallback.

## Usage across accounts

While an Alt profile is signed in, every chat with the session tools also gets
a `factory_usage` tool. It
lists Main and each signed-in Alt profile with its Standard and Droid Core
windows (percent used and reset time), and what Droid does once that account's
Standard usage runs out: move its chats to a Droid Core model, spend its extra
usage balance, or refuse them until Standard resets. Every model spends Standard
first, so an account's Droid Core limits only come into play after that.

Each account is read with the credential its chats run on: Main with the
Factory API key from Settings when one is set, otherwise Main's Droid login, and
each Alt profile with its own login. DROIDEX decrypts a login the way Droid does,
with the key file beside it or the macOS Keychain entry Droid reads through
`security`, and never refreshes or writes it. An expired token is reported as
such until Droid next runs on that account.
