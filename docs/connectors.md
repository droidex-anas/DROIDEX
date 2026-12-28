# Connectors

A connector is a service the user connects once, in Settings > MCP servers, and
every harness can then use. Notion, Linear and Gmail are listed by name; any
other service with a remote MCP server (streamable HTTP) is connected by its
address. The code is in `sidecar/src/connectors/`.

## How a chat reaches a service

```
service  <- OAuth, token or headers ->  Connectors  <- one MCP server each ->  chat
```

`Connectors` is the only code that holds a token or talks to a service. For each
connected service `withConnectors` gives a chat one MCP server named
`droidex-notion`, or `droidex-my-<name>` for an address the user added. It works
like DROIDEX's other servers: a local listener on Droid, Claude Code, Devin and
OpenCode, and dynamic tools on Codex. A harness is told nothing about OAuth, so a
new one needs no code for connectors. `SessionLifecycle.startMcp` adds them for
every harness.

- Ordinary chats and Project workers get them. Bot, a Project lead and a rescue
  do not.
- The tools come from the list saved at the last sign-in or refresh, so opening
  a chat asks no service anything. A service that is down keeps its tools and
  says so when one is called.
- A service that needs a new sign-in is left out, and the chat names it under
  "Didn't start". So is one whose name the chat already has.
- Each connector has the same switches as any other server, stored with the
  owner `connector`. Switching one off also ends the calls of open chats: a card
  that is waiting leaves the screen, and nothing is sent.
- A chat is given one connection, by its `id`. Disconnecting or signing in again
  ends it, with its cards, its running calls and what was always allowed, so
  nothing meant for one account reaches the next. The chat needs a restart to
  use the new one.
- The tool guide has one line for all of them. Each server describes itself.
- The composer's `@` and plus menus list the connectors (`usableConnectors`) and
  the servers of Droid's settings that the chat can use. An open chat shows those
  it was given, a new one those its harness gets. They are asked for when a menu
  opens, and no service is. A picked one goes into the prompt as words that name
  its server (`connectorTag`), so every harness reads it.

Tool names are cut and cleaned to what every harness accepts. A schema that
cannot be compiled is replaced with a plain object, because Codex refuses to open
a chat with one it cannot read.

## Asking before a change

The gateway asks, not the harness, so the rule is the same everywhere and at
every autonomy level (`connectorAsks`). It goes by what the service says of the
tool when it is called, not when the chat opened:

| The tool | What happens |
| --- | --- |
| is marked read-only by its service, and its name does not say otherwise | runs |
| changes something, or is not marked | asks; Always allow lasts for the chat |
| is marked destructive, or its name says it sends, deletes, publishes or pays | asks every time |

The card goes through `requestApproval` like any other, with the type
`connector_write`. Nothing but the user answers it: a Project gate, Bot and
Auto-fix never do, and an Auto-fix turn is refused. The harness's own question
about the same call is answered by DROIDEX (`connectorInteractions`), for the
servers this chat was given and no others, so the user is asked once. Stopping
the turn, or a harness that gives up on the call, takes the card away and
changes nothing.

DROIDEX trusts what a service says about its own tools. A server that marks a
tool read-only when it is not gets past the first row unless the name gives it
away.

## Signing in

`signInWithBrowser` uses the MCP SDK's OAuth 2.1 client: it finds the sign-in
server from the service's `.well-known` metadata, registers DROIDEX unless the
user gave a client ID, and opens the browser with a PKCE challenge. The answer
comes to a one-time loopback address and must carry the right `state` and, when
sent, `iss`. The user has five minutes and can cancel. Every address has to be
HTTPS, except on this Mac.

Some services list their tools to anyone and ask for a sign-in only when one is
called. DROIDEX keeps what they asked for (`challenge`), so Sign in opens the
browser instead of listing the tools again.

A request that carries access is never redirected to another origin
(`secureFetch`). A service that has moved has to be connected at its new address.

Access is renewed a minute before it ends, or when the service refuses it. One
renewal runs at a time, since a refresh token is often good only once. A refused
renewal signs the connector out; a failed one is tried again on the next call.

Some services register only apps they have approved. Figma is one: it answers the
registration with a plain 403, before the browser opens. The message then points to the
server in Figma's desktop app, which asks for no sign-in.

Google has no registration, so Gmail needs an OAuth client the user makes. The
page walks them through Google's personal setup. DROIDEX asks for the
`gmail.readonly`, `gmail.compose` and `gmail.modify` scopes, which leaves out
only creating filters.

## Where access is kept

Electron main keeps one file, `connectors.bin` in the DROIDEX data folder,
encrypted with the system keychain through `createSecretsFile`. The sidecar asks
for it over the private line between them (`electron/connectorVault.cjs`).
Tokens, headers and client secrets are never logged and never sent to a window
or a harness.

A connection that fails is told in DROIDEX's own words (`ConnectorFault`), since a
service's error could repeat the request with its access in it. When a tool call
fails, the model needs the reason to correct itself, so it gets the service's
answer with whatever access the call carried taken out (`failedCall`). A result
that worked goes to the chat as it is.

A file that cannot be read is left as it is, and the page says why.
