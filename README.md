# DROIDEX

**A Mac app for coding agents, with a Bot you text to get work done and a canvas to design on.**

DROIDEX runs Claude Code, Codex, Factory Droid, Devin, OpenCode, Copilot CLI,
Grok Build and Antigravity in one window, on the accounts you already have. Work with an agent
directly, or tell Bot what you need and let it run the agents for you. When the
work is a screen, design it on the canvas in the same app.

[![Latest release](https://img.shields.io/github/v/release/droidex-anas/DROIDEX?label=download&color=orange)](https://github.com/droidex-anas/DROIDEX/releases/latest)
[![macOS](https://img.shields.io/badge/platform-macOS-lightgrey.svg)](https://github.com/droidex-anas/DROIDEX/releases/latest)
[![License](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)

[**Download for macOS**](https://github.com/droidex-anas/DROIDEX/releases/latest)
· [Website](https://droidex.vercel.app)
· [Contributing](CONTRIBUTING.md)

## Bot

Bot is a chat at the top of your sidebar. You text it the way you'd text a
colleague:

> The login page breaks on Safari. Can you get it fixed and tell me when there's
> a pull request?

It picks an agent, starts it in a chat of its own, checks what came back, and
texts you the result. You can keep writing while it works. The chats it starts
are ordinary DROIDEX chats, so open one whenever you want to see what the agent
actually did.

Bot asks before it merges into your main branch. The question shows up in the
chat and you press an answer. It deploys, publishes and cleans up by itself.

You can also hand it one of your own chats and go do something else. It answers
the agent's questions, allows the routine steps, and writes down every step it
allowed in that chat.

When it needs a website, the page appears live in the conversation. Take control
to sign in or click around yourself. Bot can't see what you do there, and carries
on when you give the page back.

It keeps notes on how you like things done and sets reminders when you ask. Both
are in its panel, where you can change or delete them. You also choose its name,
face, personality and hat. Yes, there are hats.

Bot thinks with Claude Code, Codex or Droid and uses that plan's allowance, up to
a limit you set. It works while DROIDEX is open and your Mac is awake.

## Design canvas

Switch to **Design** and describe a screen. The agent builds it on a board as
frames of running React, so you can press the buttons and open the menus while
you decide whether you like it.

You don't have to explain every small change in words. Click an element and set
its text, spacing, type or colour yourself, and the edit is saved to the frame's
source. Draw an arrow or leave a note on the board and the agent reads it. If you
would rather work in the code, each frame's source is one click away.

Paste a Figma link to bring in a frame you already have. Pick a design system for
the canvas, or ask for one made from your project, and new frames use its colours,
type and components.

The agent can read your project while it designs, but your repository stays as it
is unless you ask for changes there. When a frame is ready, export it into the
project as source files, or save it as an image.

## The rest of the app

**Chats.** Each chat keeps the agent it started with. The sidebar shows which ones
are working, which are done, and which are waiting for you. If an agent starts
subagents, you can read their work beside the main chat.

**Review.** Every file an agent changed opens with its diff. For GitHub
repositories, pull requests, checks and review comments are in the app too, linked
to the chats they came from.

**Browser and Mac apps.** Agents can open pages, click, fill in forms, take
screenshots and read the console to check their own work. They can also use the
apps on your Mac in the background, with your pointer left alone. You set what
they may do in each app under **Settings → Computer use**.

**Files, documents and terminals.** They open next to the chat. Documents and
Markdown files are one editable page that saves as you type.

**Projects.** Give DROIDEX a bigger goal and a lead agent plans it, hands tasks to
workers, and checks what they deliver. [How Projects work](docs/projects.md).

**Library and memory.** What your agents make is kept with its versions. Tell one
agent how you like things done and the others know it as well.
[Library and memory](docs/library-memory.md).

**Automations and voice.** Schedule a prompt, or have a new chat start on its own.
Talk instead of typing when you feel like it. [Automations](docs/automations.md).

**Remote.** Follow chats and approve requests from your phone over an encrypted
connection, with no extra account and no VPN. [Set up Remote](docs/remote.md).

**Profile.** See your token use and streaks, and publish them at
`https://droidex.vercel.app/public/yourname` if you want to. Conversations, files,
paths and costs are never part of it.

## Supported agents

| Agent | What you need |
| --- | --- |
| Claude Code | The Claude Code CLI, with its own sign-in or key |
| Codex | The Codex CLI, or the one inside the ChatGPT app |
| Factory Droid | The Droid CLI |
| Devin | The Devin CLI, signed in with `devin auth login` |
| OpenCode | The OpenCode CLI, signed in with `opencode auth login` |
| Copilot CLI | GitHub's Copilot CLI, signed in with `copilot login` |
| Grok Build | xAI's Grok CLI, signed in with `grok login` |
| Antigravity | Google's Antigravity CLI, signed in with `agy login` |

You need at least one. First-run setup can install the ones you're missing, and
**Settings → Setup & updates** shows which are signed in.
[Agent setup notes](docs/agents.md) covers Devin and using your subscriptions with
Droid.

## Install

1. Download the DMG for
   [Apple silicon](https://github.com/droidex-anas/DROIDEX/releases/latest/download/droidex-arm64.dmg)
   or [Intel](https://github.com/droidex-anas/DROIDEX/releases/latest/download/droidex-x64.dmg).
   DROIDEX needs macOS 13 or later.
2. Drag DROIDEX into Applications and open it once. macOS shows a security warning.
3. In the DMG, double-click **Open Privacy & Security**.
4. Find the DROIDEX notice, click **Open Anyway** and confirm.

DROIDEX is **self-signed and not notarized**, which is why macOS asks the first
time. Every release is signed with the same certificate, so your permissions carry
over to the next version. Each release includes `SHA256SUMS` to check a download
against.

DROIDEX checks for updates through Sparkle and tells you when a new version is
ready. Nothing downloads or installs until you approve it.

## Privacy and diagnostics

Your projects, terminals, and conversation history stay on your Mac. Agents
talk to their own providers using your own accounts, and GitHub features use
your GitHub CLI login.

Release builds send two kinds of data, and you can turn off each one under
**Settings > Privacy & diagnostics**:

- **Crash reports**, so bugs get fixed. They include crash details and device
  and runtime information, tied to the same random IDs as the analytics below.
- **Anonymous usage analytics**, so we know how many people use DROIDEX. On each
  day you open or return to it, the app sends a random user ID, a random ID for this PC,
  how many PCs are linked to it, the app version, your platform and architecture,
  and whether the installation is new. Computers you link share the user
  ID and this switch. The counting service, PostHog, also sees the IP address the
  request comes from, and is told not to look up a location from it.

DROIDEX never sends us your prompts, messages, file contents, repository names, or
paths. Reports you send with `/bug` or `/feedback` go out only when you submit
them.

When you run a command on [a PC you linked](docs/link.md), your project's files go
to that PC only, sealed so that the relay between them can't read them.

Found a security problem? Please do not open a public issue. Follow
[`SECURITY.md`](SECURITY.md).

## Build from source

You need macOS 13 or later, Node.js 22, and npm.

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
| `npm test` | Run the tests your changes reach |
| `npm run test:all` | Run every unit test |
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
- [Agent setup notes](docs/agents.md)
- [Adding a harness](docs/adding-a-harness.md)
- [Projects](docs/projects.md)
- [Library and memory](docs/library-memory.md)
- [Automations](docs/automations.md)
- [Remote](docs/remote.md)
- [DROIDEX Link, your PCs working for each other](docs/link.md)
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
