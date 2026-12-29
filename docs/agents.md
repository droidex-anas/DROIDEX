# Agent setup notes

DROIDEX runs each agent through its own CLI and sign-in. Most need nothing more
than that. These have more to know.

## Devin

Devin runs through the Devin CLI's ACP connection (`devin acp`), using your
existing CLI sign-in, not an API key. Setup offers the official script or
`brew install --cask devin-cli`; sign in in a terminal with `devin auth login`.
Devin chats can lead Projects and run project threads. They support streaming,
tools, approvals, Stop, model selection, planning, resume, and native subagent
views. Copies start idle with bounded transcript context, including copies from
a selected answer; that context is sent once with the first prompt. Steering waits
until the current turn finishes. Account usage meters are not supported. Devin accepts edits in both
Supervised and Auto-accept edits: it has no mode that asks before edits.

## Copilot CLI, Grok Build and Antigravity

All three use the MCP servers set up in their own CLI, and get
[the ones in Droid's settings](connectors.md#servers-from-droids-settings) like every
other harness. Copilot gets only those reached by an address, since it does not start
a server that runs from a command.

Grok also reads Claude Code's settings. On its own, it takes
`"defaultMode": "bypassPermissions"` there as leave to edit files and run tools
without asking. DROIDEX overrides that for its own chats with a Grok hook, so the
mode you pick in DROIDEX decides. With that setting on, the modes that ask before
commands ask before every one, including those Grok knows only read. Narrower allow
rules in your Grok or Claude Code settings still apply. The hook does not run on a
computer whose administrator allows only managed hooks.

Each gets DROIDEX's own instructions and the Library header in its system prompt.
Copilot and Grok have a switch in the Library that turns their own memory off.
Antigravity offers no way to turn its own memory off, so it has no switch.

All three can lead a Project, work in one, be chosen by Bot for a chat of its own, and
be what Bot itself thinks with. In that work DROIDEX decides every step that acts,
whatever you allowed in the CLI's own settings. A setting that turns hooks off, yours or
an administrator's, also stops a CLI from asking. DROIDEX sees that only once a step has
run that way, then stops the turn and says so. This needs Copilot CLI 1.0.119 or
Antigravity 1.6.4, or newer.

Bot does not open Copilot or Grok in a repository whose own files would start hooks,
plugins or MCP servers. Bot is told why, and can give that work to another account. On
Antigravity those files are left out, and with them the skills and rules you added to
it.

## Use subscriptions with Droid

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
