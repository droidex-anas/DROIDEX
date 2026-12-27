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

## Copilot CLI and Grok Build

Both use the MCP servers set up in their own CLI. DROIDEX does not pass them the
servers in Droid's settings, because each would open a browser sign-in for the
ones that need it.

Grok also reads Claude Code's settings. With `"defaultMode": "bypassPermissions"`
in `~/.claude/settings.json`, Grok edits files and runs tools without asking,
whatever mode the chat is in, and DROIDEX cannot override it. Run
`/import-claude` in Grok to make it stop reading that setting.

Neither can run Bot or Project work yet.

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
