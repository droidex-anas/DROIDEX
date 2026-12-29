# Adding a harness

A harness is an id in `PROVIDER_KINDS` and one entry in `HARNESSES`, both in
[`packages/protocol/src/harnesses.ts`](../packages/protocol/src/harnesses.ts).
The pickers, Settings, onboarding, Bot, Library, Projects, the CLI installer and
the sidecar all read it. A CLI that speaks ACP over stdio needs that entry, an
icon, its skills and MCP servers, and a test. Nothing else changes.

## Steps

1. **See what the CLI really answers.** Run it and send `initialize` and
   `session/new`. Keep the reply for your test. Trust it over the CLI's docs:

   ```sh
   printf '%s\n' '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":1,"clientCapabilities":{}}}' | <command> <launch arguments>
   ```

2. **Add the definition.** Put the id in `PROVIDER_KINDS`, where its place is its
   place in the pickers. Then copy the nearest entry and fill in every field. A
   missing one is a type error, and each field says what it means.
3. **Say no where the harness cannot do something.** `null` or `false` hides it
   everywhere. Start with `bot`, `projects`, `library` and `sessionImport` as
   `null`, and turn each on once you have seen it work with the real CLI. `bot` also
   needs a place in the welcome, in
   [`crewSpots.ts`](../src/components/bots/welcome/crewSpots.ts).
4. **Add the icon.** `mark` is a key of `MARK_PATHS` in
   [`ModelIcon.tsx`](../src/components/ModelIcon.tsx). A mark that is not there
   is a type error.
5. **Say where it keeps skills and MCP servers.** Add a line to
   [`skillHarnesses.ts`](../sidecar/src/providers/skillHarnesses.ts) and
   [`mcpHarnesses.ts`](../sidecar/src/providers/mcpHarnesses.ts), which the Skills
   and MCP servers pages read. The compiler asks for both.
6. **Add a test** in `sidecar/src/providers/<id>/`. `fakeHarness` in
   [`acpHarnessFixture.ts`](../sidecar/src/testing/acpHarnessFixture.ts) starts a
   CLI that answers what you recorded in step 1. Test only what is particular to
   this harness. The shared behaviour is tested once, in
   `AcpHarnessProvider.test.ts`.
7. **Try the real CLI**: signed out, send, stream, stop, approve, deny, edit a
   file, resume after a restart, and one of DROIDEX's own tools.

## The ACP runtime

`runtime: { kind: 'acp', … }` runs the harness on the shared provider in
`sidecar/src/providers/acp/`. It reads models, effort, modes, commands and
resume from the CLI's own answers. The entry only adds what those cannot say:

| Field | Set it when |
| --- | --- |
| `minimumVersion` | An older version lacks something DROIDEX relies on. |
| `modes` | Always: the values the CLI gives for acting and for planning. |
| `pinnedOptions` | An option turns the CLI's approvals off. It is set before every prompt. |
| `sessionMeta` | The CLI takes its approval settings when a session opens. |
| `systemPrompt` | The CLI takes text for its own system prompt. Without it, DROIDEX's guidance goes into the first message. |
| `turnUsageMeta` | Its `usage_update` says what the turn used, and it keeps no log DROIDEX can read. DROIDEX then keeps one. |
| `memoryOff` | An argument or variable turns the CLI's own memory off. The Library then offers a switch, described by `library.note`. |
| `launchEffort` | Some version fixes the effort at launch. A change then restarts the process and loads the same chat. |
| `storedLogins` | The CLI wants `authenticate` for a login it already has. Never list a method that opens a sign-in. |
| `commandMcpServers` | It runs MCP servers given as commands. |
| `clearedEnv` | A variable in the user's environment turns the CLI's approvals off. |
| `toolNameMeta` | A tool's real name is only in `_meta`. |
| `modelAccessMeta` | It lists models the account cannot run, and says so in `_meta`. |
| `mcpDispatcher` | The model calls MCP tools through one tool of the CLI's. |
| `planRequest` | The CLI asks to leave planning with a request of its own. |
| `hiddenCommands` | A slash command changes approvals or mode. |

Every approval goes through DROIDEX, so never pass a flag that approves by
itself. DROIDEX also never answers "always allow": it remembers that choice
itself, and the CLI keeps asking.

`sessionImport` lists the chats a user started in the CLI itself. The shared provider asks
the CLI for them with `session/list` and reads one with `session/load`, never from the CLI's
own files. Check with the real CLI that a replay holds the prompts, answers and tool calls.
An imported chat keeps the time of each message when the CLI sends it as
`_meta.agentTimestampMs`.

For how much of a plan is left, set `usage.planLimits` and add a reader to `PLAN_LIMITS`
in the same file as `APPROVALS` below. It asks the CLI itself, never a private endpoint
or a keychain, and must not spend anything. A log of tokens that the CLI keeps needs a
parser in `sidecar/src/usage/`.

Bot and Project work need a `HarnessApprovals`, named in `APPROVALS` in
[`harnessProviders.ts`](../sidecar/src/providers/harnessProviders.ts). Its `start`
makes the CLI ask before every step that acts, whatever the user or the folder allows,
most often with a hook in a folder of DROIDEX's own. Try it with the CLI's own allow
rules on, in a subagent, after a resume, and in a repository with hooks of its own.
[`copilotApprovals.ts`](../sidecar/src/providers/copilot/copilotApprovals.ts) is the
shortest example.

To answer predictions and suggestions, set `answersQuestions` and name a `HarnessQuestions`
in `QUESTIONS` in the same file. Its `start` must leave the CLI without tools, and nothing
of the session may stay behind. Ask it to read a file, and look at what it keeps in its home.
[`copilotQuestions.ts`](../sidecar/src/providers/copilot/copilotQuestions.ts) is the
shortest example.

## A harness that does not speak ACP

Use `runtime: { kind: 'own' }`, write a `ProbedProvider` in
`sidecar/src/providers/<id>/`, and add its loader to `OWN_PROVIDERS` in
[`harnessProviders.ts`](../sidecar/src/providers/harnessProviders.ts). The
compiler asks for the loader if you forget it.
