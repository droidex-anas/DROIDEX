# DROIDEX

**One desktop app for all your coding agents.**

Run Factory Droid, Claude Code, Codex, and Devin side by side, and keep every chat,
terminal, browser session, diff, and pull request attached to the work that
produced it.

[![Latest release](https://img.shields.io/github/v/release/droidex-anas/droidex-releases?label=download&color=orange)](https://github.com/droidex-anas/droidex-releases/releases/latest)
[![macOS / Windows / Linux](https://img.shields.io/badge/platform-macOS%20%C2%B7%20Windows%20%C2%B7%20Linux-lightgrey.svg)](https://github.com/droidex-anas/droidex-releases/releases/latest)
[![License](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)

[**Download**](https://github.com/droidex-anas/droidex-releases/releases/latest)
· [Website](https://droidex.vercel.app)
· [Contributing](CONTRIBUTING.md)

## Why DROIDEX

Agents are getting better. The workflow around them is still messy. One task
lives in a chat, another is running in a terminal, the diff is somewhere else,
and the pull request sits in a browser tab.

DROIDEX puts all of it in one place. It is built around your project and the
work happening inside it, not around one model or one chat window.

## What you can do

**Use every agent from one app.** Start sessions with Factory Droid, Claude
Code, Codex, or Devin using the CLIs and accounts you already have. Each session keeps
the agent it started with, so switching projects never switches tools under you.

Devin runs through the Devin CLI's ACP connection (`devin acp`), using your
existing CLI sign-in, not an API key. Setup offers Devin's installer where supported; otherwise install the CLI manually, then sign in in a terminal with `devin auth login`.
Devin chats can lead Projects and run project threads. They support streaming,
tools, approvals, Stop, model selection, planning, resume, and native subagent
views. Copies start idle with bounded transcript context, including copies from
a selected answer; that context is sent once with the first prompt. Steering waits
until the current turn finishes. Account usage meters are not supported. Devin accepts edits in both
Supervised and Auto-accept edits: it has no mode that asks before edits.

**Run work in parallel without losing track.** The sidebar sorts conversations
by what they need from you: waiting for input, still working, ready to review,
or done. When an agent spins up subagents, open an agent in the side pane to
read its prompts, thinking, tools, and replies alongside the main conversation.
Claude and Codex agents stream into that same view; Droid Task transcripts
update from their saved files while the pane is open. Saved messages remain available when
you reopen the chat.

**See exactly what the agent did.** Tool activity reads like a summary, not a
wall of logs. Every file the agent changed opens in Review with the diff it
produced, and one click takes you to the live Git changes.

**Give your agent a real browser.** DROIDEX includes a built-in browser that
agents can drive. They can open pages, click, fill forms, scroll, take
screenshots, and read the console and network, so they can check their own
work in a running app. A floating picture-in-picture view lets you watch the
agent's browser or Codex computer use while you stay in the chat. Drag its
header to move it, enlarge it to inspect, or hide it and restore it from the
small **Show preview** pill. The preview closes when the turn finishes; the
page chip below the agent's final response reopens the browser.

**Keep terminals and files next to the chat.** Terminals, a file browser, and
previews live in the same window as the conversation that needs them.

**Design working interfaces on a canvas.** Switch to **Design** and describe
what you want. Droid, Claude Code, and Codex work as design engineers, creating
named interactive frames with the selected design system. Your project stays
available as context; generated interfaces belong on the canvas unless you ask
for repository changes.

**Stay on top of pull requests.** For GitHub repositories, DROIDEX shows pull
requests, checks, and review comments inside the app. It links chats to their
pull requests automatically and lets you group the sidebar by pull request.

**Schedule work for later.** Send a prompt to a conversation at a set time, or
set up automations that start new chats, all from one list.

**Talk instead of type.** Voice mode lets you speak to your agent without
leaving the conversation.

**Keep your laptop in charge from your phone.** Remote gives you an encrypted
view of tasks, messages and approvals. Pair with an authenticator and approve
the device locally, with no remote account or VPN. [Set up Remote](docs/remote.md).

**See and share your coding activity.** Profile keeps token activity, DROIDEX
session count, streaks, and harness/model rankings in a local SQLite ledger.
Publish an optional signed profile at `https://droidex.vercel.app/public/yourname`
without publishing conversations, files, paths, costs, or device data.

## Supported agents

| Agent | Setup |
| --- | --- |
| Factory Droid | DROIDEX can install it for you during onboarding |
| Claude Code | Uses the Claude Code CLI already installed on your computer, with its own sign-in or key |
| Codex | Uses the Codex CLI already installed on your computer, or the one inside the ChatGPT app on macOS |

If an agent is missing, DROIDEX tells you in the agent picker instead of failing
mid-task. Each CLI handles its own sign-in; **Settings → Setup & updates** shows
whether it is signed in.

### Use subscriptions with Droid

On an Apple silicon Mac, open **Settings → DroidProxy** to install DroidProxy,
connect a supported subscription through its browser sign-in, and add its models
to Droid's model picker. DROIDEX verifies the download checksum and leaves the
macOS app approval to you. If macOS blocks the first launch, approve DroidProxy
in **System Settings → Privacy & Security**, then open it again.

The page shows accounts already connected in the running DroidProxy app. Click
a connected provider heading to expand or collapse its accounts. Connect
opens browser sign-in for Claude, Codex, Gemini, Kimi, Grok, and Meta when the
running app supports it. Junie and Copilot use DroidProxy's own connection
flow; **Open to connect** opens that app, and the account list refreshes when
you return to DROIDEX. If multiple DroidProxy copies are installed, **Open app**
targets the copy serving the local proxy.

For accounts backed by DroidProxy auth files, **Enable** and **Disable** change
that account's routing state in both apps. The last enabled account for a
provider stays on, matching DroidProxy's own control.

**Apply** updates `~/.factory/settings.json` with a backup and refreshes the
model picker. If you disable every provider, **Remove proxy models** clears the
previously applied entries. DroidProxy runs locally and must be open to serve
those models.

## Install

1. Download the latest installer for your operating system from the
   [releases page](https://github.com/droidex-anas/droidex-releases/releases/latest):
   macOS DMG (Apple silicon or Intel), Windows x64 installer, or Linux x64 AppImage.
2. Install it with the normal flow for that platform: drag DROIDEX into
   Applications on macOS, run the installer on Windows, or make the AppImage
   executable and open it on Linux.
3. Follow the first-launch steps on the releases page.

DROIDEX checks for updates and tells you when a new version is ready. macOS uses
Sparkle; Windows and Linux use electron-updater. Nothing downloads or installs
until you approve it.

## Privacy

Your projects, terminals, and conversation history stay on your computer. Agents
talk to their own providers using your own accounts, and GitHub features use
your GitHub CLI login.

Release builds send two kinds of data, and you can turn off each one under
**Settings > Privacy & diagnostics**:

- **Crash reports**, so bugs get fixed. They include crash details and device
  and runtime information, tied to a random local ID.
- **Anonymous usage analytics**, so we know how many installations are active.
  They include a random installation ID, the app version, your platform and
  architecture, and the release channel. The analytics service also sees the IP
  address the request comes from and the approximate location it resolves to.

DROIDEX never sends your prompts, messages, file contents, repository names, or
paths. Reports you send with `/bug` or `/feedback` go out only when you submit
them.

Found a security problem? Please do not open a public issue. Follow
[`SECURITY.md`](SECURITY.md).

## Build from source

You need Node.js 22 and npm. DROIDEX develops and packages for macOS, Windows,
and Linux; native release artifacts are built on their matching operating system.

```bash
npm install
npm ci --prefix sidecar
npm run electron
```

For renderer-only development, run `npm run dev`. Copy `.env.example` to `.env`
for local overrides.

| Command | Purpose |
| --- | --- |
| `npm run dev` | Start the frontend dev server |
| `npm run electron` | Build the sidecar and launch DROIDEX |
| `npm run build` | Create a production build |
| `npm run test` | Run app and Electron tests |
| `npm --prefix sidecar run test` | Run sidecar tests |
| `npm run typecheck` | Check app TypeScript |

The full list lives in the
[command reference](docs/generated/project-reference.md).

## Contributing

Contributions are welcome, from bug reports to new features.
[`CONTRIBUTING.md`](CONTRIBUTING.md) covers setup, validation, pull requests,
and the required DCO sign-off. [`AGENTS.md`](AGENTS.md) is the engineering guide
the project reviews against, and [`CODE_OF_CONDUCT.md`](CODE_OF_CONDUCT.md)
applies to everyone taking part.

Changing behavior across the renderer, Electron host, and sidecar? Start with
the [architecture overview](docs/architecture.md).

## Documentation

- [Architecture overview](docs/architecture.md)
- [Automations](docs/automations.md)
- [Command reference](docs/generated/project-reference.md)
- [Runbooks](docs/runbooks.md)
- [Release guide](docs/releasing.md)
- [Release controls and observability](docs/deployment-observability.md)

## License and trademark

DROIDEX is open source under the [Apache License 2.0](LICENSE). You may use,
modify, and redistribute it, including commercially, as long as you follow the
license: keep the copyright and attribution notices, ship the [NOTICE](NOTICE)
file, and state prominently in any file you changed that you changed it.

The DROIDEX name, logo, and visual identity are not covered by the license. If
you fork DROIDEX, rename your build and say plainly that it is a fork of
DROIDEX, with a link back here. [`TRADEMARKS.md`](TRADEMARKS.md) covers what
that means in practice. Fork it, build on it, sell it if you like; just do not
present it as though you wrote it.
