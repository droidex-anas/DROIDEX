# Secrets for agents outside DROIDEX

A Claude Code or Codex CLI running in the user's own terminal can use the
secrets saved in DROIDEX under the same rules as an agent inside the app:

- the agent never sees a value;
- every run waits for the user to approve the exact command on a DROIDEX card,
  and every config file for them to approve the exact file (from then on the
  file holds the value in plain text, which the card says);
- DROIDEX starts the program itself, with no shell, and scrubs the value from
  the output in its common forms and encodings. A program that disguises the
  value some other way can still print it, so approve only programs you trust.

Nothing about the in-app path changes: values stay in Electron main, cross to
the sidecar only for one approved run, and approvals reach main only from the
app window's IPC, never over the bridge or the new endpoint.

```
terminal: claude / codex
   │  MCP over HTTP, Authorization: Bearer <client token>
   ▼
sidecar: outside endpoint, 127.0.0.1:<port>/mcp  ── same four tools,
   │                                                same plan, approve and run code
   │  private process channel
   ▼
main: vault, client records, pending entries ◄── app window IPC: approve / decline / paste
```

## The endpoint

Loopback MCP over streamable HTTP, served by the sidecar
(`sidecar/src/secrets/outsideEndpoint.ts`). It listens on `127.0.0.1` only, on
a port saved with the agents, so the harness config keeps working across
restarts. The port is kept while any agent is connected and picked again when
the first agent connects after all were disconnected. It serves exactly
`secret_request`, `secret_run`, `secret_connect` and `secret_list`.

- Listens only while at least one agent is connected.
- Every request needs a valid bearer token; a missing or wrong one gets a bare
  `401`. Requests with an `Origin` header, or a `Host` other than
  `127.0.0.1:<port>`, are refused (a web page, DNS rebinding).
- Bodies are capped at 64 KB, connections at 32, open cards at 3 per agent.

The endpoint lives in the sidecar, not main, so that main never parses
untrusted MCP traffic or starts the programs a run asks for. A Unix socket was rejected: neither
CLI speaks HTTP over one, and the launcher it would need cannot be the app's
own binary (the `RunAsNode` fuse is off).

## Connecting

Settings → Passwords & keys → "Agents outside DROIDEX" has one row per harness.
**Connect** sets it up in one click (`electron/outsideAgentSetup.cjs`):

- **Claude Code**: main runs `claude mcp add --scope user --transport http
droidex-secrets <url> --header "Authorization: Bearer <token>"` with no
  shell, since running sessions rewrite `~/.claude.json`.
- **Codex**: main writes a `[mcp_servers.droidex-secrets]` table with `url`
  and `http_headers` into `$CODEX_HOME/config.toml` (default `~/.codex`),
  keeping the rest of the file. These are the keys Codex's own
  `RawMcpServerConfig` reads for a streamable HTTP server.

The token is 32 random bytes. It never reaches the renderer: main writes it
straight into the harness config and keeps only its SHA-256, in
`agent-secret-clients.bin`, encrypted with safeStorage like the vault. A client
record is `{ id, harness, tokenHash, createdAt, lastUsedAt? }`.

For each request the sidecar sends the presented token to main
(`identify-client`), which compares hashes in constant time and answers
`{ client: { id, name } }` or `{ client: null }`. The card names the caller
from main's record ("Claude Code" or "Codex"), never from anything the agent
sends.

**Disconnect** voids the token in memory first and drops that agent's pending
entries, so an approved run that has not yet taken its values never can. It
tells the sidecar to close the agent's cards and stop any run, removes the entry
from the harness config (best effort), and then writes the record file.

## Cards

Outside cards belong to no chat. On the wire they are an `OutsideSecretCard`:
the request or run without `appSessionId`, plus `agent: { id, name }`. A
sidebar row ("Claude Code is waiting") and a system notification open them in
a sheet that uses the chat's own request and run cards. The notification names
the secret, never the command's arguments.

A card closes when the user answers, when its agent is disconnected, or when no
call has waited on it for 2 minutes. The tools keep the in-app contract: they
wait 45 s, return `waiting`, and the agent calls again with the same arguments.

An outside call has no project folder, so `secret_run` requires an absolute
`cwd`, which takes the project folder's place in `planSecretRun`. The card
shows it.

## Limits

- **The token is readable by anything running as the user.** It sits in plain
  text in `~/.claude.json` or `config.toml`, like any MCP header. Whatever reads
  it can ask as that agent, but it cannot approve anything.
- **Blocking the tools inside DROIDEX chats is a speed bump, not a wall.** Chats
  have their own secret tools, so Claude chats disallow `mcp__droidex-secrets`
  and Codex chats turn the server off. A chat that reads the token from the
  config can still call the endpoint. Every run still needs the user's approval
  on a card.
- **On a Mac shared with other accounts**, the saved port is free while DROIDEX
  is closed. Another account could listen on it and collect the token from a
  terminal agent that calls it then.
