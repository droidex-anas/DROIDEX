# Secrets for agents outside DROIDEX (design)

Status: approved and built. Builds on the in-app agent secrets feature
(`feat/agent-token-input-ui-d8f287`).

## Goal

A Claude Code or Codex CLI running in the user's own terminal can use the
secrets saved in DROIDEX under the same rules as an agent inside the app:

- the agent never sees a value;
- every run waits for the user to approve the exact command on a DROIDEX card;
- DROIDEX starts the program itself, with no shell, and scrubs the value from
  the output in its common forms and encodings. A program that disguises the
  value some other way can still print it, so approve only programs you trust.

Nothing about the in-app path changes: values stay in Electron main, cross to
the sidecar only for one approved run, and approvals reach main only from the
app window's IPC, never over the bridge or the new endpoint.

## Shape in one picture

```
terminal: claude / codex
   │  MCP over HTTP, Authorization: Bearer <client token>
   ▼
sidecar: outside endpoint, 127.0.0.1:<port>/mcp  ── same three tools,
   │                                                same planSecretRun / runSecretCommand
   │  private process channel (as today)
   ▼
main: vault, client records, pending entries ◄── app window IPC: approve / decline / paste
```

## Decisions

### 1. How an outside harness reaches the tools

**Loopback MCP over streamable HTTP, served by the sidecar.** It listens on
`127.0.0.1` only, on one port chosen at random the first time the user connects
an agent and saved in settings, so the harness config keeps working across
restarts. It serves exactly `secret_request`, `secret_run` and `secret_list`,
nothing else from the in-app servers.

Claude Code speaks this natively; Codex should too, but its `http_headers`
setup has not yet been checked against a real Codex CLI. Settings → Secrets lists Claude Code and Codex,
one row each, and **Connect** sets the harness up in one click
(`electron/outsideAgentSetup.cjs`):

- **Claude Code**: main runs the user's own `claude mcp add --scope user
  --transport http droidex-secrets <url> --header "Authorization: Bearer <token>"`
  with no shell, since running sessions rewrite `~/.claude.json`.
- **Codex**: main writes a `[mcp_servers.droidex-secrets]` table with `url` and
  `http_headers` into `$CODEX_HOME/config.toml` (default `~/.codex`), keeping
  everything else in the file.

Each harness has one connection; connecting again replaces its token, and
Disconnect voids the token, then removes the entry. The token never reaches
the renderer: main creates it and writes it straight into the harness config,
where it sits in plain text, readable by any process of the same user, as any
MCP header does. An earlier build showed a command to copy instead. It
protected nothing more, and the user found the setup awkward.

Rejected alternatives:

- *A Unix socket (0600) plus a stdio launcher.* Neither CLI can speak HTTP over
  a socket, so it needs a launcher program. Packaged builds can no longer run
  the app's own binary as Node (`RunAsNode` fuse is off), so the launcher would
  be a shell script around `nc -U`, which is fragile and has no Windows story.
  The socket's only gain is "same user only", and the token gives the same
  boundary in practice: any process of the same user can read the harness
  config anyway.
- *Putting the endpoint in main.* Main would then spawn commands and parse
  untrusted MCP traffic in the process that holds the Keychain identity. The
  sidecar already owns the runner and the tool code.

Hardening on the endpoint:

- Listens only while at least one client exists; off by default.
- Every request needs a valid bearer token. Requests that carry an `Origin`
  header, or a `Host` other than `127.0.0.1:<port>`, are refused (blocks a web
  page and DNS rebinding).
- Request bodies are capped (64 KB); each client may hold at most 3 open cards.
- A missing or wrong token gets a bare `401`, with nothing about why.

### 2. How an outside caller is identified and named

**One client per harness, created by the user.** A client is
`{ id, harness, tokenHash, createdAt, lastUsedAt? }`; main derives the name
from the harness. The token is 32
random bytes, shown or installed once, never stored: main keeps its SHA-256.
Client records live in main, encrypted with safeStorage in their own file next
to the vault (`agent-secret-clients.bin`).

For every MCP request the sidecar sends the presented token to main
(`identify-client`); main hashes it, compares in constant time, and answers
with `{ client: { id, name } }` or `{ client: null }`. The sidecar keeps no client list, so
there is nothing to go stale.

The card names the caller with main's record, never with anything the agent
sends: **"Claude Code (terminal) wants to run…"**, with a small "outside
DROIDEX" tag. The name is the harness's: "Claude Code" or "Codex".

What this cannot prove: which process holds the token. Anything that can read
`~/.claude.json` can call as that client. That gains it no more than the agent
already has: it can only ask, and the user still sees and approves each exact
command.

### 3. Where the card appears

Outside cards are not tied to a chat. On the wire they are an
`OutsideSecretCard`: the request or run without `appSessionId`, plus
`agent: { id, name }` from main's record. Inside the sidecar a card's owner is
`{ appSessionId }` for a chat or `{ clientId }` for an outside agent; the
channel to main carries one or the other.

- **In the window**: a row in the sidebar's waiting list, "Claude Code
  (terminal) is waiting", opens a sheet holding the same `SecretRequestCard` /
  `SecretRunCard` the chat uses. One component, one set of buttons, the same
  IPC calls.
- **When the window is not in front**: a system notification, raised by the
  renderer like the thread-attention banners: "Claude Code (terminal) wants to
  run a command with GH_TOKEN". It never shows the command's arguments (they
  can carry repository names or paths). Clicking it brings the window forward
  and opens the sheet on that card.
- **No window open** (app in the tray): the same notification; main opens the
  window on click.

An outside card closes when the user answers, when its client is revoked, or
when no call has waited on it for 2 minutes (the agent gave up or the terminal
closed). The tools keep the in-app contract: they wait 45 s, then return
`waiting`, and the agent calls again with the same arguments.

### 4. Where an outside run executes

In the app a run's folder must be inside the chat's project folder. An outside
call has no chat, so `secret_run` on the outside endpoint **requires an
absolute `cwd`**, and that folder plays the project folder's role in
`planSecretRun`: the program must be installed outside it and its repository,
the same login and alias checks apply, and the card shows the folder
prominently. Everything else in the plan and the run is the existing code.

### 5. Revoking a client

Settings → Secrets → "Agents outside DROIDEX" lists each client with its last
use. **Disconnect**:

1. main deletes the record (the token stops working on the next request);
2. main drops that client's pending entries, so a card answered a moment later
   finds nothing to approve, and a run that was approved but not yet started
   can no longer take values;
3. main tells the sidecar `secrets.client-revoked`, which aborts that client's
   open cards and any run in progress;
4. if no client is left, the sidecar closes the listener.

Connect again creates a new client with a new token. Disconnect also removes
the entry from the harness's own config, best effort: if that fails, the
leftover entry holds a dead token and only fails to connect.

## What does not change

- `take-values` stays one-shot and only after main's own approval; main ties
  every pending entry to its owner (chat run or client) and checks it on take.
- Approve, decline, paste and pick-saved still come only from the main window's
  top frame through the preload; the outside endpoint has no route to them and
  neither does the bridge or Remote.
- No shell, same reserved environment names, same scrubbing, same warnings.

## Code touched

- `sidecar/src/secrets/outsideEndpoint.ts` (new): HTTP listener, auth, Host and
  Origin checks, one MCP server per request with the three tools.
- `sidecar/src/secrets/secretTools.ts`: take an owner instead of a chat id;
  `cwd` comes from the input for outside owners.
- `sidecar/src/secrets/outsideCards.ts` (new): open-card registry for clients,
  with idle expiry and revoke.
- `electron/agentSecrets.cjs`: client records, `identify-client`, owner on
  pending entries, revoke.
- `electron/agentSecretsIpc.cjs`: `secrets-clients-*` handlers (list, connect,
  disconnect, move-port), same sender check as today.
- `packages/protocol/src/secrets.ts`: owner field.
- `src/components/secrets/`: the outside sheet, the Settings section, the
  notifier.

## Verification

- Focused tests: token check (good, wrong, revoked), Host/Origin refusal,
  disconnect during a wait, `take-values` refused for a disconnected client's
  approved run, and Codex connect and disconnect leaving the user's own
  config as it was.
- Live check: a real `claude` CLI in a terminal, connected from Settings, asks
  for `GH_TOKEN`, runs `gh api user` after approval from a notification, and
  sees only scrubbed output; then disconnect and confirm the next call fails.
- Security review of the endpoint before merge.

## Open questions for you

1. **Which secrets an outside client may use.** Proposed: all saved secrets,
   since every run is approved anyway. Alternative: pick per client.
2. **Folder scope.** Proposed: any folder, shown on the card. Alternative: bind
   each client to folders chosen when connecting it.
3. **Where the card opens.** Proposed: a sheet opened from the sidebar's
   waiting list and from the notification.
