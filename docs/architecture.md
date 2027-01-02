# Architecture

DROIDEX is split into three runtime surfaces: the React renderer, the Electron host, and the Node sidecar. Dedicated Node worker threads isolate high-frequency history persistence, provider-file reconciliation, transcript parsing, and full-text indexing from agent orchestration.

## Runtime flow

```mermaid
flowchart LR
  User[User] --> Renderer[React renderer]
  Renderer --> Preload[Electron preload API]
  Preload --> Main[Electron main process]
  Main --> Sidecar[Node sidecar WebSocket bridge]
  Sidecar -. browser requests over private IPC .-> Main
  Main --> Pages[Browser pages in webview guests]
  Sidecar --> DroidSDK[Factory Droid SDK]
  Sidecar --> DroidCLI[Droid CLI child processes]
  Sidecar --> HistoryWriter[History persistence worker]
  Sidecar --> HistorySearch[History search worker]
  HistoryWriter --> CanonicalHistory[(Canonical SQLite history)]
  HistorySearch --> SessionFiles[(Provider transcript files)]
  HistorySearch --> CanonicalHistory
  HistorySearch --> SearchCache[(Derived SQLite FTS5 cache)]
  Main --> Updater[Download and update endpoints]
```

## Components

| Area | Path | Responsibility |
| --- | --- | --- |
| Renderer | `src/` | React UI, local state, settings, onboarding, session views |
| UI primitives | `src/components/ui/` | Shared controls and floating layers built on the design tokens in `src/lib/themeTokens.ts`, `tailwind.config.js` and `src/index.css`; the spec is `docs/design-system/` |
| Electron main | `electron/main.cjs` | Window lifecycle, bridge process management, browser pages and the agent's browser requests (`electron/nativeBrowser*.cjs`), downloads, update checks |
| Electron preload | `electron/preload.cjs` | Narrow API boundary between renderer and Electron main process |
| Native browser preload | `electron/nativeBrowserPreload.cjs` | Browser automation bridge for embedded native browser flows |
| Sidecar | `sidecar/src/` | Local WebSocket bridge, Droid SDK session lifecycle, CLI discovery |
| Wire contracts | `packages/protocol/src/` | Shared bridge, MCP, and Canvas types (`@droidex/protocol`) and Zod wire schemas (`@droidex/protocol/wire`) |
| History worker threads | `sidecar/src/historyPersistenceWorker.ts` | Independently supervised writer and index workers for batched durability, file reconciliation, transcript extraction, and SQLite FTS away from the sidecar event loop |

## Data and control boundaries

- The renderer does not call the Droid SDK directly. It communicates through preload APIs and the sidecar bridge.
- The Electron main process owns local process lifecycle and injects bridge configuration into the sidecar.
- Browser teardown releases simulated focus before Chromium detaches the frame. Closing a page, unloading an idle page, or switching profiles waits up to 500 ms for the debugger to acknowledge the change. Hiding a page alone keeps focus emulation active.
- Main owns every browser page. The renderer mounts each chat's page as a `<webview>` only with a one-time token main issues, and main binds, hardens and navigates it. The sidecar's browser tools reach main directly over a private IPC channel opened when main spawns it (`sidecar/src/browser/desktopBrowserChannel.ts`, `electron/nativeBrowserRequests.cjs`): each request carries its own id and is answered on the same sidecar run, nothing is replayed after a restart, and while main works on a page it tells the renderer's Browser host to keep that page mounted and awake, pane open or not. A page is laid out at its session's viewport: Fit follows the pane, and a standard size (desktop, laptop, tablet, mobile) keeps its own CSS size in the pane, drawn scaled down with a CSS transform, so the user sees what the agent reads. Agents read pages from Chromium's accessibility tree, cross-site frames included through their own debugger sessions (`electron/browserReading.cjs`, `electron/browserFrames.cjs`), and screenshots have sensitive fields painted over in main before the image leaves (`electron/browserScreenshot.cjs`, `electron/browserMasking.cjs`). Agent actions are trusted CDP input sent from main (`electron/browserActions.cjs`, `electron/browserKeys.cjs`), keys to the frame that holds the focus. Actions that move a page on, and waits, run one at a time per page, in the order they came, while reads run alongside; `browser_wait` is checked in main as the page changes (`electron/browserWait.cjs`). A page's questions, file choosers, downloads and leave warnings are the agent's while its step runs and for five seconds after, unless the user clicks or types there, and the user's otherwise (`electron/browserInterruptions.cjs`, `electron/browserFiles.cjs`). After a step the agent is told which lines of the page tree are new (`electron/browserChanges.cjs`). The page script is called only in the preload's isolated world (`electron/browserPageScript.cjs`), never through the page's own world.
- On macOS, main owns two menu bar items and the window under the bot's (`electron/menuBar*.cjs`). That window is a second renderer page, `menu-bar.html` (`src/menu-bar/`), showing the same bot chat over its own sidecar connection. It runs the store as a `companion`: it reads what the app window saved and never writes the app's drafts, defaults or snapshots. Whatever needs the app's window goes there through `menuBar.panel.openInApp`, with a chat's id or a place from `src/lib/windowPlaces.ts`. Both pages load `src/main.tsx`, which imports the panel or mounts the app, so the app's entry stays one chunk. The app window publishes the recent chats main lists (`src/components/MenuBarChats.tsx`).
- Main starts the sidecar as an Electron utility process (`electron/utilitySidecar.cjs`), and `sidecar/src/utilityParent.ts` presents that process's message port as Node's process IPC, so every private channel to main works unchanged. Packaged builds lock the runtime so no other program can run code under the app's Keychain identity, which unlocks saved secrets: Electron's RunAsNode, `NODE_OPTIONS` and inspector fuses are off, cookies on disk are encrypted with the same identity, main loads only from the integrity-checked `app.asar`, every build is signed with the hardened runtime, and the installed app refuses to start with a remote-debugging switch. The sidecar and the Canvas runtime ship beside the archive under `resources/sidecar`, so the fuses do not check them. `npm run release:verify:mac` checks the fuse wire and the signature flags, and runs its runtime smokes on a copy with only RunAsNode turned back on.
- The sidecar owns Droid SDK calls and child process environment shaping. It removes `FACTORY_API_KEY` unless a key is explicitly configured.
- Before main first starts the sidecar it reads `PATH` from the user's login shell (`electron/loginPath.cjs`) and puts those entries first, so an app opened from the Dock finds Homebrew and user-installed tools the way Terminal does. If the shell fails or takes over five seconds, the inherited `PATH` stays.
- Live canonical session state stays in the sidecar. A bounded write-behind queue sends lossless event rows and latest-wins summary/child snapshots to the history worker in ordered transactions.
- Packaged builds require a bridge token. Development builds may allow local no-token access with `BRIDGE_ALLOW_LOCAL_NO_TOKEN=1`.
- A program that keeps an API key in its own config never gets a saved one. `secret_connect` has the user allow one key for one https site, and answers with a loopback base URL and a stand-in to write into the config instead. The listener is in main (`electron/secretConnections.cjs`): it swaps the stand-in for the value on each request to that site, only where it stands alone in a credential header, removes the value from the answer in its usual spellings, returns redirects unfollowed, and never sends a value to this computer. The value therefore never reaches the sidecar, a file, or an agent. Stand-ins and the listener's port are kept on the secret's own record in the vault, so deleting a secret, or turning off a site in Settings, ends them. They work only while DROIDEX is open, and for any program that has the stand-in, not only the agent that asked.
- Agents outside DROIDEX (a Claude Code or Codex CLI in the user's terminal) reach the four secret tools on a separate loopback MCP endpoint in the sidecar (`sidecar/src/secrets/outsideEndpoint.ts`). It listens only while the user has connected one in Settings → Passwords & keys, which puts the endpoint and a token into that harness's own MCP settings (`electron/outsideAgentSetup.cjs`), on a port main saved. It checks every request's bearer token with main, which keeps only SHA-256 hashes, encrypted, in `agent-secret-clients.bin` (`electron/agentSecretClients.cjs`), and it refuses any `Origin` header and any `Host` other than the loopback address. Its cards belong to no chat: they open in their own sheet in the window, and are answered through the same preload IPC as a chat's. Disconnecting a harness drops its pending entries in main, so nothing it opened can run afterwards. See `docs/internal/outside-agent-secrets.md`.

### Sidecar session core

- `appSessionId` is the stable top-level application identity. `childSessionId` is the stable logical child identity within its `parentAppSessionId`; `providerSessionId` is the replaceable backend identity, never a renderer key.
- `SessionManager` is the composition root and public command coordinator. It retains public dispatch, cross-module routing, and shutdown ordering.
- `FactoryRuntime` is the narrow SDK seam; `DroidRuntime` is its production adapter. A Droid steer is `add_user_message` with a caller-minted `messageId`, delivered when the user message carrying that id arrives and dropped on discard, acknowledged Stop or close. Slash-command candidates use ordinary delivery. `DroidTurn` keeps the app turn open across Droid's follow-on loops and an in-flight interrupt, observing an active loop through its terminal idle before emitting one final result. The SDK owns main-loop conversion; only late-loop notifications are buffered and converted here. Child sessions still queue.
- `SessionRegistry` owns top-level sessions only: the live parent map, stable application identity, provider aliases, canonical parent summary persistence, and projected summary reads. Children never enter `SessionRegistry` or `sessions.list`.
- Droid chats enter durable `sessions.list` history after a completed user/assistant exchange. App-owned Claude, Codex, Devin and OpenCode chats enter after their first durable prompt, including interrupted first turns. Sessions without a durable prompt remain visible only through the live registry. Once admitted, an app-owned primary chat retains its cached summary and DROIDEX title if its transcript becomes unavailable or returns with only a header, including across restarts; file reconciliation never deletes app-owned notices. Missing files are excluded from indexing until they return. Delete/archive tombstones live only in renderer storage, so they survive metadata caps and catalog omissions to keep retained chats hidden.
- If full-text search initialization fails while cached summaries remain readable, catalog listing and loading remain available and search is disabled. History health carries the cause and repair instructions to a banner and toast, including on connect and snapshot recovery. The shared search database is preserved for repair because missing transcripts cannot reconstruct retained summaries.
- `ChildSessions` is the one stateful generic owner of parent-child membership, canonical child identity, provider replacement, admission, capacity, queues, turns, settings, cleanup, exact context/compaction targets, and child persistence/hydration. Spawn ownership is indexed during hydration, admission, and link changes so child deltas do not scan historical siblings.
- `SessionTimeline` owns history listing and restore, child replay, status entries, and the canonical record-before-emit path for live transcript events. Routed non-Droid child output uses the same provider transcript writer in a separate `provider-sessions/<childSessionId>.jsonl` file. Each coalesced child run is persisted immediately because it has no independent turn-settlement callback. The child header records its parent, keeping it out of top-level history; child replay resolves the stable child identity to that file. Stored tool calls and results retain `pollsChildSessionId` and `interrupted`, preserving hidden child polling and interrupted labels on replay.
- Turns a Claude or Codex chat takes outside DROIDEX, in the terminal or the provider's app, are appended to its transcript when the chat comes on screen, is imported again, or gets its next prompt (`outsideTurns.ts`). A `native_position` line in the transcript says how far it covers the provider's session file; it is written at the end of each DROIDEX turn and with each append. Turns are never matched against each other. An idle agent that predates the new turns restarts before its next prompt. Limits: a chat already on screen does not update live; prompting it in both places at once is not supported, though nothing stored is lost or reordered; a chat without a position takes only turns begun after its last change; and a rewritten session file adds nothing and is followed from there.
- `SessionVoice` forwards live speech to the voice surface and sends finished utterances through `SessionTimeline` as spoken chat rows. Provider transcript files retain the speaker, spoken mark, and corrected text under one stable row id for reload and paging.
- Completed child waves retain their result previews until the parent accepts them. Pending and running siblings block delivery; manual and automatic compaction retry it on settlement. Stop and Send now never accept a wake. Accepted wakes use the ordinary background-turn error owner.
- `SessionContext` owns context snapshots, polling, compaction generations, and usage carryover. Parent and child targets remain isolated by `appSessionId` or the exact `parentAppSessionId + childSessionId` pair.
- Task children carry the name of their task, or the first line of their brief when it has none, and the effective model/reasoning from that exact provider-session launch as separate metadata. The renderer never derives a child model from its label or parent session; stable child IDs remain available in row diagnostics when labels repeat.
- `SessionCompaction` owns compaction-limit policy, provider arming, automatic notification transitions and watchdogs, and live or historical manual compaction. Child automatic settlements validate the captured parent, runtime, turn, and configuration generations before publishing or mutating state.
- `SessionInteractions` owns permission and question correlation, equivalent-signature grants, and the Spec-to-Auto transition. After successful Registry unregister, Lifecycle calls `forgetSession()`, which discards module-owned state without resolving callbacks or emitting events. PR 4 introduces no deterministic shutdown settlement; that behavior remains deferred.
- Approval and question requests carry stable `requestId`s. The renderer keeps each session's pending requests in arrival order and settles only the matching id; consumers display the first pending request. Questions retain headers, option descriptions, and multiple selections as `{ selected: string[], custom?: string }` answers. Claude serializes selections into its question-text keyed answer map; Codex keeps arrays; Droid receives its scalar answer at its adapter boundary.
- A question marked `whileWorking` blocks nothing: Codex's `request_user_input_async` returns at once, and its questions arrive on an `agentMessage` item. The card stays docked above the composer through the end of the turn. The answer goes out as an ordinary user message quoting the question, which steers the running turn or starts the next one. The transcript never draws that message: the question is an `AskUser` call there, and the answer or dismissal is its result, even when it lands turns later. Answering, dismissing, Stop and closing the chat retire the card; a restart does too, and the unanswered question's row stays.
- Approval `detail` carries concrete tool input separately from the provider's explanatory `title`; file changes may carry `diff`. `canAlwaysAllow` requires a grant signature and provider permission, and `SessionInteractions` enforces it on both grant reuse and settlement. `refuse` declines an action without interrupting Claude or Codex; `cancel` stops the turn. Droid's SDK exposes only `Cancel` for refusal. Droid CLI 0.119 asks once for a whole Script tool call; the Droid transport expands that request into its calls' own confirmations before the SDK validates it, so the bundle rules give the one answer and a script call is never always-allowed.
- `SessionEventFlow` owns stream and notification normalization, per-app/per-source terminal gating, and transcript-before-side-effect ordering. It has one callback into Manager for the coupled policy that remains there.
- Factory PR auto-fix follow-ups become status rows carrying `pullRequestUpdate` and stay hidden from the chat feed. The initial chat history response includes the latest primary notice per PR across the stored transcript chain. Live notices update the same per-chat state, which survives transcript paging and memory release. While Droid watches a PR its card says so and offers no Auto-fix, so one watcher acts on it.
- Canvas tool calls are identified by their reserved MCP server, tool name, and tool-use ID. `SessionEventFlow` projects their arguments and results to `CanvasActivity` before recording or emitting them. App-owned provider files store the projected rows and the live call's occurrence ID, preserving saved frame names and revisions across reload. Droid's native file stays provider-owned, with safe occurrence-specific correlations stored beside the app profile. Backward replay resolves each result against its preceding call, including calls outside the page window, without sharing mutable projection state across pages.
- `SessionLifecycle` owns primary-session create, resume, lazy resume, send queueing, pending steers, Send now, interruption, and ordered cleanup. Parent close calls one semantic `ChildSessions.closeParent()` operation rather than maintaining another child map.
- Temporary worktree cleanup is a single expiring `sessions.worktreeRemoval.remove` request. `TemporaryWorktreeCleanup` owns cancellation before checking Git; `SessionLifecycle` scopes admission to the checkout and descendants. Pending opens, active provider runtimes, or any observable process working inside the checkout keep it. Settled off-screen runtimes may be released under the normal retirement ownership rules, and an open during safety checks cancels cleanup immediately. The renderer never receives deletion authority. Admission, runtime matching, and history matching use canonical filesystem paths, including aliases and missing descendants. Boot history reconciliation finishes before historical path identities are captured; those identities apply only after Git succeeds, while committed ownership is still held. Explicit cleanup discovers raw session-owned processes afresh before retirement and checks the OS working directories of the visible process table again before committing removal; provider plumbing stays excluded. Observed checkout claims belong to a process identity until it exits, independently of later transcript activity, reparenting, or a later chdir. Draft changes cancel the pending renderer request through store observation. Utility PTY creation inside the managed `.worktrees` shape acquires a checkout-scoped lease in `SessionLifecycle` over Electron’s private sidecar IPC channel: acquisition atomically cancels checking cleanup or refuses committed removal. Terminals outside that shape cannot overlap a temporary checkout and never depend on the sidecar; temporary cleanup enforces the same segment invariant on canonical paths so no unfenced checkout is removed unasked. Ownership crosses instance boundaries because two profiles can share one repository: every temporary marker carries the creating profile’s instance identity (one stable id per profile, created atomically on first boot), only owner-tagged checkouts are candidates for that cleanup, and admission into a foreign-owned temporary worktree is refused outright — the owning instance may delete it at any moment, so nothing here may open into it. Ownerless markers are never auto-cleaned by anyone, so work beside them is safe to admit. Because Git unlinks the checkout’s `.git` pointer mid-deletion, the ownership probe is continuous rather than marker-only: a checkout root that still exists but whose metadata is already unreadable refuses admission too, so the refusal never lapses between the owning instance’s commit and the tree’s disappearance, and a target that turns out gone despite a failed Git result still reanchors history before its intent retires. Because shape alone cannot distinguish permanent `.worktrees/<name>` checkouts from temporary `.worktrees/<name>/<repo>` ones — a permanent checkout can even hold a subfolder named after the repository — the probe walks the entire `.worktrees` region from its outermost occurrence — a deeper directory literally named `.worktrees` must not discard the enclosing checkout's ownership — probing every `.git` file anchor along the way so foreign ownership or disappearing metadata anywhere refuses admission, and only a live temporary boundary with no anchoring metadata anywhere means deletion in progress. Temporary and persistent worktrees share the `.worktrees/<name>` namespace, so creation never nests a temporary checkout inside a persistent one, and deletion refuses any temporary whose `<name>` directory is itself a checkout: admission treats that outer anchor as authoritative, so such a tree could not stay fenced mid-deletion. A native fork holds its admission until the copy's first prompt has been sent, because a stored copy has no runtime pinning its checkout before then. Canonical stored-summary mutations (stored updates, provider replacement, reanchoring) serialize through one registry chain so a concurrent writer cannot persist a pre-reanchor cwd into the same durability boundary; renderer ownership pins every draft page parked anywhere in the tab strip, not only the focused one. Electron holds the lease for the life of the terminal process and releases it on exit or kill: node-pty’s child chdirs only after fork, so a shorter lease could end before the process is observable at its checkout, and a live shell inside the checkout pins it anyway. Leases do not expire; channel disconnect releases them for crash recovery. Electron refuses to spawn on a stale sidecar generation.
- The sidecar bundles the Node-only Git helpers from `electron/gitWorktrees.cjs` to repeat temporary-marker, checkout-shape and data-safety checks. Its final synchronous fence commits exclusive admission immediately before spawning non-forcing Git removal. The ten-second checking deadline cannot release committed admission: Git exit (with a six-second SIGKILL deadline) releases it. Bot can also remove a worktree the user wants gone (`removeFinishedWorktree`), temporary or not, through the same admission, reanchoring and recovery: only one whose removal loses nothing, with the process check alone to notice a terminal in it, and with a two-minute Git deadline because such a checkout often has its packages installed. Opens during that short destructive phase fail with an actionable message; unrelated checkouts remain available. Renderer timeout sends cancellation, disconnect leaves only bounded checking work, and shutdown cancels checking requests and awaits committed Git operations, with force-exit timed beyond Git’s six-second SIGKILL deadline. Because those deadlines only protect graceful shutdown, removal supervision is also durable: the sidecar writes one operation-keyed intent file synchronously before admission commits, so no crash after that point — including mid-Git — can lose the evidence, and overlapping operations never erase one another. A live generation retires its own intent only after history reanchoring is durable, so a crash cannot strand chats on a deleted directory without a recovery record. A reanchor that finds nothing left to move still flushes history before it succeeds, because an earlier attempt may have staged the new cwds without making them durable. Claude Code files transcripts by a project key derived from the cwd, so reanchoring also copies each Claude chat's transcript to the key of its new cwd before the intent retires; the copy is published atomically and never overwrites, a failed copy keeps the intent for a retry, and recovery repeats it whether or not the chats had already moved; an inherited intent is retired only with its target, because nothing else proves that generation’s orphaned Git finished. Reconciliation repeats on a slow unref’d timer rather than running once, because a retry can fail while the orphaned Git is still removing the tree and only a later round observes it finished; a confirmed-gone target is reanchored before its fence lifts. On startup the sidecar fences admission into every surviving intent target synchronously before the bridge accepts work, then retries each removal through the fully revalidating path. A damaged tree keeps its fence rather than admitting work into an uncertain deletion. History reanchoring also yields to opens and never globally blocks them.
- Provider `steer(text, mentions, steerId)` resolves `true` for confirmed consumption, `false` for definitive refusal and report recovery or user-prompt requeue, `withdrawn` for confirmed take-back, or `unconfirmed` when consumption or cancellation cannot be established. Unconfirmed handoffs never replay.
- `session.withdrawSteer` carries `appSessionId`, `steerId`, and a `requestId`; `session.steerWithdrawn` echoes those identities with `withdrawn` and, on success, the full prompt text and mentions. True means the model cannot see the prompt: app-owned queued prompts are removed immediately; Claude harness-held steers require `cancelAsyncMessage` confirmation or a matching cancelled lifecycle frame. That confirmation survives provider shutdown. Codex and Droid harness-held steers return false. Lifecycle retains the latest 64 withdrawn or delivered outcomes per live session so repeated requests replay the receipt. The renderer keeps a lost withdrawal marked and retries once per bridge reconnect; it never infers withdrawal from the pending list. Pending summary rows publish `canWithdraw`; only listed steers offer Send now or take-back. Send now retains harness ownership until settlement even while the prompt also waits in `pendingSends`. Confirmed withdrawal settles the original steer without delivery or fallback requeue.
- Workspace sessions pass their selected folder to Factory unchanged. Folder-less sessions remain `workspaceKind: none` in navigation, while their Factory runtime uses the app-owned `chats/` directory under `DROIDEX_USER_DATA_DIR`, or [its teammate's own](session-tools.md#teammates); DROIDEX creates it before opening the session, resumes the session from it (Claude Code files sessions under the directory they ran from), and never uses the user's home directory as an implicit workspace.

### A chat's harness

A chat's transcript begins with the harness, native session and settings it was
created with, and that line is never rewritten. For a chat that has changed its
harness, the history database's settings hold one row under `session.harness:` with
the harness it is on now and what resumes each one it left (`leftHarnesses`). It is
written in the same transaction as the chat's summary row, and both win over the
transcript's first line. A chat without the row reads its harness from that line.
A session native import finds under a harness the chat left belongs to that chat.

### Chat preferences

`fastMode` and `contextWindowTokens` are per-chat preferences, independent of
reasoning effort. Both live on `app_sessions` as nullable columns (`fast_mode`,
`context_window_tokens`) written in the same statement as the rest of the
summary; history schema v5 adds them, and NULL means the chat never chose. The
summary, provider transcript head and adjacent settings preserve an explicit
`false` and an explicit window across resume and history reconstruction.

`fastMode` starts explicitly off on Claude Code and Codex chats; omitted settings
updates leave it unchanged. Droid does not support it. Model catalogs publish
`supportsFastMode` when known.

Claude Code receives `settings.fastMode` at launch and `applyFlagSettings` live.
A contradictory result adds one quiet unavailability status row per runtime.
Codex receives `serviceTier: priority | default` on thread start, resume and every
turn start; changes affect the next turn. This records requested routing, not a
promise of delivered speed. Codex 0.157.1 accepts and echoes both tier values.

`ultracode` is Claude Code's standing order to plan big work as workflows of
agents. It runs at any reasoning level and is stored in the history database's
settings under `session.ultracode:`, and beside the transcript like fast mode.
The summary records what the user asked for; `supportsUltracode` on a catalog row
says whether that model can run it, and is absent on harnesses that have no
Ultracode. A chat moved to a model that cannot run it keeps the request.

The CLI reports availability through `getSettings`. One that reports none is too
old to run Ultracode below `xhigh`, so no row offers it. Claude Code turns
Ultracode off when a level arrives without it, so `ClaudeSession` always sends the
two together. Codex's `ultra` is a real reasoning level. On Claude it is only read
from records saved, or Project leads started, by 1.7.18 or earlier, as `xhigh` with
Ultracode on.

Codex's `persistent` is a reasoning level on the wire too, listed only by the models
that have it. It keeps a turn going for hours in place of a level, so the renderer
shows it as a switch that locks the effort slider (`src/lib/persistentMode.ts`).
Turning it off sets the level from before, which is remembered only while the app
runs, or else the model's default. Bots and suggestions do not offer it, and a side
chat of a persistent chat runs at the model's default level.

### Local Projects

`projects/ProjectService` owns the Project records (`projects/records.json` in
the profile folder) and each Project's folder beside them, and is their only
writer. `projects/formats.ts` holds the grammar of every Project file and of a
worker's report; `projects/projectFolder.ts` holds the path whitelist and the
version check every edit passes. The sidecar opens Projects during startup and
publishes `projects.snapshot` after each record change. `projects/bridge.ts`
validates commands and replays the first reply to a resent request ID. The
renderer validates snapshots and replies with the shared Projects wire schemas.
`ProjectWakeQueue` delivers messages, reports, timers and pull request updates
one lead turn at a time. See [Projects](projects.md#waking-the-lead).

`PrWatchService` keeps one durable watch per pull request in
`pr-watches.sqlite`, with the chats that follow it. All watches share one timer
and one batched GitHub request; a PR is read in full only when that request
shows it changed. A chat follows the PRs it opens, and is woken once for each
result: when the checks of a commit finish, and when the PR becomes ready to merge
later, such as by an approval. Auto-fix also wakes it with review comments and
conflicts. One chat per PR is woken, once checks and reviewers are done and what
it hears still stands on the latest commit. It then carries on with what the user
asked for: a merge asked for in the chat runs on the watched PR like any other
command at the chat's permission level. The prompt names whoever
commented without push access, so the agent asks before acting on their words. A busy chat is
woken when it is free. An agent turns Auto-fix on only in a turn the user
started and never moves it from another chat; the user's switch does both.
Watches outlive turns, runtimes and restarts, and end when the PR merges or
closes, which keeps its last card.

The bridge sends every watch on connect and each change after it. The renderer
writes a watch's reads to the PR links of its chats (`refreshPullRequestLinks`),
which the card, the sidebar and settling all read. Factory Droid's native watch
notices also travel in session history, so a card can show the latest PR status
from any loaded transcript window.

A chat's own tools for
starting and steering other chats arrive the way the browser's and automations'
do: the `droidex-sessions` in-app MCP server for Droid, Claude Code, Devin and
OpenCode, or deferred dynamic tools using the same handlers for Codex. Codex
does not start local MCP listeners, and unattended automation runs receive
neither set. The sidebar tools read the sidecar's own chats and their
organization (titles, pins, archived and deleted, owned by the sidecar and
broadcast to windows as `chats.organization`), so they work with no window
open. See [Session tools](session-tools.md) for the
tool contract, and [Projects](projects.md) for the Project files.

### Child runtime residency

- Every live child runtime is a provider operating-system process. One measures roughly 350 MiB resident while doing nothing, so the four concurrently live child runtimes the budget allows are the largest single memory cost in the application.
- `childRuntimeBudget` decides admission and which idle runtime is evicted under pressure. `childRuntimeRetirement` decides when a runtime may be released with no pressure at all, and `ChildSessions` owns both timers and the close itself.
- A runtime is released after `CHILD_RUNTIME_IDLE_RETIREMENT_MS` (5 minutes) without use, and only once the child is fully settled: the parent no longer reports it running, no turn is streaming, nothing is queued or compacting, no interrupt is in flight, no mutation is pending, no open attempt is outstanding, and the last result has reached history. A child doing work is never retired, however long its runtime has sat unused.
- Retirement closes the provider process only and writes nothing to the child's transcript. The child, its persisted transcript, and its history survive. Opening it again paints history first and then reloads the provider session.
- The wake-up is a single timer armed for the earliest deadline and only while some runtime is actually retirable, so an app with nothing idle has no timer at all.

### Session runtime residency

- A top-level session's provider runtime is the same kind of operating-system process, roughly 355 MiB and 17 threads. A user working across several workspaces holds one per open session for the whole app run.
- `sessionRuntimeRetirement` decides when a session runtime may be released and owns the single wake-up timer; the release itself is the ordinary `SessionLifecycle` close, so the session, its persisted transcript, its history, and its sidebar row survive and the next prompt reloads the provider session.
- The retirement policy targets at most one retirable off-screen runtime: over-cap sessions are released longest-idle first, while the remaining off-screen session retains the 5-minute budget. Failed releases remain live and count toward the cap, but retries wait five minutes, so the live count can temporarily exceed one.
- A session is released after `SESSION_RUNTIME_IDLE_RETIREMENT_MS` (5 minutes) measured from both its last reply and the moment the user last switched away from it, and only when it is fully settled: not on screen while the window is interactive, no turn streaming, no unanswered plan or approval, nothing queued, compacting, interrupting, or stopping to send now, no child agent working, no embedded browser open (an agent Bot started is released all the same, and its page closes), no question of a Bot chat about an app open or its answer still unused, no agent-owned child process running, no live voice call, and no model choice still to reach the provider. While the desktop window is hidden, minimized, or in low-power tier (`app.backgroundWork`), settled on-screen panes start a fresh 5-minute idle grace (including panes added while already hidden) and retire once that grace elapses; returning to interactive cancels pending hidden-pane retirement.
- Nothing is retirable until the renderer has reported which session is on screen, and each candidate runs a fresh process-ownership check (`hasOwnedProcesses`), revalidates retirement eligibility immediately before closing, and passes `abortIfOwnedProcesses` into `SessionLifecycle.close()` so process cleanup aborts before sending any signal if the kill snapshot itself sees live owned children. If either check finds owned work, the monitor wakes to publish it and retirement retries after a short backoff while leaving the runtime open and registered.
- Viewing a released session costs nothing: the transcript is served from persisted history in under 10 milliseconds regardless of its length. Selecting a chat while the window is interactive reloads the provider session in the background after a 1-second settle delay (`sessionRuntimeWarmUp`, about 0.7 seconds), so the runtime is usually back before the user sends. Selection warm-up pauses while the window is hidden or low-power and re-warms the focused chat when the window becomes interactive again. Both `sessionRuntimeWarmUp` and `browser.open` wait for any in-flight runtime close before resuming or opening a browser, so returning focus or opening a browser mid-retirement never drops the warm-up or closes the new browser. Neither release nor warm-up writes a transcript row.
- A sidecar restart applies the same rules before spending anything. `SessionAdoption` resurrects the sessions recorded in `live-runtime-v2.json`, which spawns a provider process each, so it asks `sessionRuntimeRetirement` first and leaves any session already past the budget or over the idle count cap closed and reopenable rather than spawning a process for the first sweep to release. A restart takes every provider process, browser, and pending edit with it, so the journal records when each session was last active and adoption reads the exit phase and journalled child statuses alongside it. Sessions interrupted mid-turn, waiting on the user, or holding unsettled children are resurrected as before. A normal quit keeps only Project chats that were mid-turn (`persistForQuit`), so the next launch continues them; any other chat waits for its user. The journal names the sidecar that wrote it, and while that sidecar still runs another one on the same profile leaves its sessions and processes alone; the Electron main process also holds a single-instance lock per profile.
- Adoption waits for boot history reconciliation and leaves an already-open runtime alone. The journal's streaming flag identifies an unfinished turn; a settled chat can retain a running phase. A new turn clears the prior interruption reason. Missing canonical metadata produces an interruption diagnostic; it never invents a provider or model to resume a chat.

### History persistence

- `HistoryPersistence` is the sidecar-facing history seam. It keeps canonical live summary and child overlays immediately readable while persistence is pending.
- A synchronous canonical database open/schema failure disables history reads and writes until restart, reports the storage error, and starts neither history worker. The sidecar remains running without publishing an empty catalog or replacing canonical storage. The bridge snapshot and connection carry the unavailable reason; the renderer shows a persistent history banner and a repair toast.
- `HistoryPersistenceQueue` retains transcript metadata losslessly, collapses pending summaries and child records by stable identity, and enforces explicit row and byte ceilings.
- Ordinary writes flush on a short debounce or batch limit with SQLite WAL `synchronous=NORMAL`. Reconciliation drains pending transactions for read consistency without forcing a durability checkpoint. Session creation, turn settlement, provider replacement, compaction, child settlement, unregister, and shutdown additionally force a `synchronous=FULL` WAL checkpoint before the corresponding completed state is published. These boundaries await worker replies without blocking the orchestration event loop; owners revalidate the captured session or turn before applying the result.
- App-owned provider transcripts serialize appends through an asynchronous file-write queue, one per file. A line that fails is reported to the caller that wrote it and is lost; the lines after it are still written, and the head line is retried until a line lands. Turn settlement and close wait for the queue and for every child file, and reject only when the message they closed could not be written. No transcript file or extra worker is opened at session construction. A fork of an open chat reads the source file through the same queue, so the copy holds every line queued before it and none written half-way.
- App-owned Codex, Claude, Devin and OpenCode transcripts enter history after their first durable prompt, including interrupted turns without a reply. Their stored provider and settings remain authoritative; external Droid files require a completed exchange before admission. Admission semantics version the derived file cache so unchanged files are reconsidered when that rule changes.
- One writer worker thread owns the SQLite connection and executes each batch inside one `BEGIN IMMEDIATE` transaction. A transactional writer-generation lease rejects work from a timed-out worker after its replacement starts, so late termination cannot overwrite recovered state or cross a durability checkpoint. Failed transactions roll back completely, the queue retains the batch, and the supervised client recreates a failed worker with bounded exponential retry. Live output continues while bounded queue capacity remains; durability boundaries fail visibly until recovery.
- A separate index worker owns provider-file tree reconciliation, targeted watcher reconciliation, search-text extraction, and SQLite FTS5 updates. It returns revisioned cache deltas; a missed delta triggers an authoritative snapshot before the sidecar changes its in-memory historical summaries or provider-path index. The orchestration thread never walks the provider-file tree or rebuilds the derived cache; explicit history page loads still parse only the indexed provider paths needed for that page. The first session list and a post-close list publish only after their reconciliation result is applied.
- Full-text content indexing is incremental and restartable. Each transaction advances a persisted byte cursor and indexed-tail fingerprint, so appends index only new JSONL records and a restart resumes at the last committed boundary. File replacement, truncation, or a changed indexed tail rebuilds only that provider's derived rows; deletion removes rows through an indexed provider-to-row mapping.
- Upgrade backfill is deliberately resource-light. Chats updated during the last seven days are processed first in 256 KiB target slices, paced at one slice every two seconds while the desktop is active. After Electron reports at least 60 seconds of operating-system idle time, that recent lane also uses the five-second idle cadence so a quiet machine is not ground by search backfill. An individual JSONL record that exceeds the slice ceiling is skipped so malformed or unbounded lines cannot grow worker memory without limit. Older chats stay unarmed until that same idle sample and then advance one slice every five seconds. Live transcript, streaming-session, running-child, and interactive search work pause the idle lane; the next desktop activity sample resumes it only if the machine remains idle. Large archives may therefore take days to finish without delaying active agent work.
- Renderer search commands carry a `requestId` and query. Queries of at least three characters run against the persisted FTS5 trigram index, preserve case-insensitive substring/snippet behavior, resolve provider and compaction aliases to canonical app sessions, and discard superseded request results. Results remain useful while backfill is partial and grow as older slices commit.
- Canonical durability uses `session-index.sqlite`; the separate `session-search.sqlite` holds cached file summaries and FTS5 state. The canonical schema version and user-data rows are unchanged. An absent search database is initialized from available provider JSONL; FTS schema rebuilds stay within search tables. Corrupt search storage fails without deleting the database because retained summaries for unavailable transcripts cannot be reconstructed from provider files. Quit DROIDEX, back up `session-search.sqlite` and its WAL/SHM files, then repair it or restore a known-good backup. The worker bundle ships beside `sidecar.mjs` in packaged updates.
- The worker bundle carries no third-party runtime: both worker isolates compile it, so a value import of the Droid SDK from the history graph costs the sidecar tens of MiB of resident memory for code the workers never call. `historyWorkerBundle.test.ts` gates this.

### Agents and harness adapters

A subagent, whichever harness runs it, is a child session. It passes through three
stages, and only the first knows the harness:

1. An adapter in `providers/<harness>/` turns native events into
   `ChildSessionSignal` fragments. `providers/childSessionSignal.ts` is the whole
   contract and states what an adapter owes: every ending reported through
   `status`, a `childOwner` on the agent's own rows, a `readAgentTranscript` when
   those rows never stream, and `restoreChildren` when a resumed session can still
   hear from earlier agents.
2. `ChildSessions` merges the fragments into one `ChildSessionSummary` per agent
   and publishes it. Closing a chat settles the agents still at work in it.
3. The renderer builds rows from those summaries in `agentMonitorModel.ts`. The
   card above the composer, the Subagents pane, the context panel and the
   transcript's line all draw them, with the status words of
   `AGENT_STATUS_LABEL`.

Adding a harness means writing the first stage. A harness that tells less leaves
fields out, and the surfaces show less. What it supplies for DROIDEX's own tools is
listed under [Loading the agent tools on demand](#loading-the-agent-tools-on-demand).

An agent's step is the latest event it emitted, or its reported `activity` when its
steps do not stream (`streamFidelity: 'state'`). Each row subscribes to its own
agent's step, and one shared timer drives every elapsed time, so a token streamed
by one agent renders one row.

### Child transcript views

The visible Agents detail pane owns a child-history subscription on its bridge
connection. For an autonomous Droid Task child, the existing provider-file
watcher refreshes that child's latest history after its path index reconciles.
Only the selected child is read; sibling changes do no transcript work. Reads
coalesce while one is pending and validate the exact parent, child and selection
after every await. A subscription sent before resume attaches waits for that
exact child source. Pane cleanup, connection loss, closing the chat and shutdown
end the subscription. A runtime close, such as idle retirement, only invalidates
pending reads; the reopened parent rebinds the open pane. A refresh merges the latest text
without changing selection, the oldest loaded cursor or an in-flight earlier page.
Managed Droid children retain their own runtime's event stream.

Claude requests the SDK's full subagent conversation with `forwardSubagentText`.
Tagged child rows use background ingress during and after the parent's turn.
Native message IDs assemble streamed chunks and completed content blocks without
repeating them on replay. The child's own frames supply its model; admission waits
for exact metadata instead of displaying the parent's model. Restored manifests
retain the child's transcript capability, exact spawn link and Workflow group
across resume. Workflow frames with a shared spawn key never invent a unique
child owner.

### Codex child transcripts

`CodexChildThreads` observes native children through the parent's app-server
connection. Each thread owns its item correlation and turn lifecycle; transcript
events resolve the native thread ID to the parent's stable logical child ID.
Children keep streaming after the parent turn settles, while late rows after
child settlement or parent closure are rejected. Opening a Codex child reads
its conversation without creating a Droid runtime.
The parent native thread is never admitted as a child. A saved child record that
points at that parent is rejected with guidance to start a new chat.

On parent resume, children with no saved transcript read the current native
`thread/turns/list` history after child ownership is attached. Background events
remain buffered until the listener subscribes. Notifications arriving during
that read are queued and reconciled by
item ID. An already-active text item displays its snapshot immediately, then
waits for its completed item to append the exact remainder: native deltas have
no offsets with which to reconcile that snapshot safely. New items stream
normally. Closing the parent invalidates pending reads before cleanup.

Native text and thinking events carry `textUpdate` with their item ID and explicit
`delta` or `snapshot` semantics. Child files persist this identity on each durable
chunk. History pages assemble complete items before applying their event limit,
so a streamed reply does not replay as independent fragments. Commentary and final
answers retain their distinct native item IDs.
Each stored chunk records its message's first file line. A resumed writer seeds
those positions once before appending. Lazy pages extend to the earliest position
of their selected messages and include intervening rows in chronological order;
the requested event count is soft only for that complete message span.
Extra expansion is bounded by the transcript reader's 5 MB window budget;
an oversized span reports a history error instead of cutting the reply.
Selected native messages retain their complete text within that budget.

### The agent's browser

Every harness gets the same tools, the `droidex-browser` server
(`sidecar/src/browser/`), over loopback MCP or, on Codex, as dynamic tools.
They drive the chat's own Browser page through main's private IPC, never a
debugging port. The page tree, secret masking, saved sign-ins, address checks,
the limits on `browser_evaluate` and the agent's cursor all live on that path,
so a driver attached to the page from outside would skip them.

A page nobody uses or shows sleeps, and may be unloaded (`src/lib/browserHost.ts`).
Its next use loads it again, and an agent that had read all of it or acted on it is
told so once.

The user can take a page to themselves (`browser.setUserControl`). Until they give
it back `BrowserSessionManager` refuses its agent every action and look, so a
sign-in stays unseen, and main drops the actions still queued on the page; one
already running ends on its own. Bot hears when the user gives back or closes a
page they had taken.

`browser_fill_login` signs in to a site. Main holds the logins
(`electron/nativeBrowserCredentials.cjs`) and writes one into the page itself,
only on the login's own origin and only after the user said yes on the sign-in
card, once or always for that site. The agent learns that a form was filled,
never with what, and `browser_evaluate` is off while the page holds the
password. In a chat no window shows (an automation run, a Project worker, Bot) no
card opens, and only a login set to "always" is used. The user can also copy
sites' cookies from a Chromium browser on the same Mac
(`electron/browserSignInImport.cjs`): the browser is then signed in there, so an
agent using it acts as the user without a card. Both are reached only from the
app window's own IPC, never by an agent or Remote.

### Loading the agent tools on demand

A chat carries no definitions for the browser, computer use or the simulator until the
agent wants them, only a line on what each server is for (`MCP_SERVER_DESCRIPTIONS`).
Claude Code, Droid, Codex and Devin each look tools up themselves.
OpenCode cannot, unless it is given its script tool, whose approvals do not say
which tool a script calls. So there each server lists one small `load_tools`
(`sidecar/src/onDemandMcpServer.ts`); calling it swaps in the real tools, under
their own names, for the next step. Bot's chats load them the same way. Their own
`droidex-bot` tools are always in view on Claude Code (`alwaysLoad`).

A new harness gets all three sets without changes to them. Its provider supplies four things:

- Its line in `DEFERS_TOOLS` (`sidecar/src/onDemandMcpServer.ts`), which says whether
  it looks tools up itself. Typechecking fails until the line is there.
- The chat's `mcpServers`, passed on to its CLI. `toolGuide` tells its model
  what each one is for (see [session tools](session-tools.md)).
- `mcpTools` on each approval it raises, so DROIDEX knows which tool is asking and
  the user is not asked twice.
- Tool names in its events in a form `splitToolName` (`src/lib/toolNames.ts`) reads,
  such as `mcp__server__tool`, so the chat shows the steps and the live screen.

The user can also ask for a set by name, with `@` or the composer's `+`
(`src/lib/appTools.ts`). A tag travels as one plain sentence naming the server, the
same on every harness, and shows as a chip. A Project's chats offer no tags, since a
Project gives them tools of its own.

Nothing runs before its first use. A computer use call is one short process,
its session ends after five idle minutes, and an unused page is unloaded.

### Computer use

Every harness gets the same tool, `computer_use` in the `droidex-computer`
server (`sidecar/src/computerUse/`). It runs the pinned `agent-desktop` program,
one short process per call and always without `--headed`, so the pointer and the
focused window stay the user's. Electron passes the program's path as
`DROIDEX_AGENT_DESKTOP`; without it no session gets the tool.

`ComputerUse` owns every decision, so no harness or prompt can loosen it:

- A call names its app. The sidecar resolves the name to a bundle ID among the
  running apps and passes only that on. Refs are looked up in that app's own
  snapshot before the user is asked, so one can never reach another app, or
  another element than the card named.
- `AppLevels` keeps what the user allows in each app without being asked: `ask`,
  `read`, `click` or `full`. Browsers start at `read`. The apps and parts of macOS
  that change the Mac itself, such as System Settings and Control Centre, start at
  `ask`. Every other app follows one level the user sets, `ask` at first.
  Anything above the level raises the ordinary approval card. Always allow saves
  the level that call needed, for every chat.
- DROIDEX's own windows, macOS's password and permission prompts, Keychain Access
  and Passwords are refused with no card. Only the user can answer the card: not
  a Project lead, and not an Auto-fix turn at high autonomy.
- An agent can `request_access` to an app: a level kept for every chat. The user
  answers on a card in the chat or in Settings > Computer use, and either one
  settles both. Only a lasting Allow changes the level, so an Allow once given
  elsewhere, such as by a Project, never does.
- A call waits 45 seconds for the answer, and one that comes later holds for a minute
  for the same call made again. In a Bot chat a yes holds for 30 minutes, since the
  user may answer hours later and the agent has to be told first; there the card is
  one of Bot's decisions (`docs/internal/bot-architecture.md` 4.4).
- The user can also say it in the chat: "you can always use Safari" sets Full
  access, "ask me before you use Safari" takes it back, and a line in the chat says
  so. The sidecar reads the sentence itself (`appPermissions.ts`), so it works the
  same on every harness and no agent can ask for it. The sentence must be nothing
  but the permission and name an app that is on this Mac. A message with a line
  break, a mention, quotation marks or 500 characters may hold text that is not the
  user's, so it is not read, and nor is what another chat or an automation says. The parts of macOS
  still need a card or Settings.
- The levels bound this tool, not a shell. A command an agent may run has the
  macOS permissions DROIDEX has. Nor do they bound a computer use tool of the
  harness's own, such as Codex's and Devin's, which asks in its own way. DROIDEX
  leaves those on and tells every agent to use this one unless the user names the other.

A read covers one window: the one the call names, the one the chat read last, or
the front one. It lists the app's other windows by ID.

A chat's first call starts its `agent-desktop` session, which holds its snapshots
and draws the agent's cursor. It is drawn on the screen only while the user can see
what it points at: with another window over the app, the card in the chat shows it
instead. The cursor carries the harness's name, or the chat's
title while another chat of that harness is working. Its looks are the
pictures in `src/components/computer-use/cursors`, which Settings shows and the
sidecar build copies: the user picks one, `droidex` at
first, and chats that work at the same time each take the next. The session ends
after five idle minutes or with the chat.

### The iOS Simulator

Every harness gets the same two tools in the `droidex-simulator` server
(`sidecar/src/simulator/`): `simulator_run` builds and opens the project's app, and
`simulator` reads and uses the screen. Only an ordinary chat the user opened gets them,
and only on a Mac whose Xcode has simulators: a Bot chat, an automation, a Design chat
and a Project's worker have no pane to show one in. Electron owns the devices, the
builds and which chat has which simulator. The sidecar asks it over the private IPC
channel the browser uses (`desktopRequestChannel.ts`, answered by
`electron/simulatorRequests.cjs`).

- A build that takes longer than 45 seconds goes on after `simulator_run` answers, and the
  agent waits for it with `wait: true`. That tells how the build went, which can be the
  user's own, and never shows the screen.
- Every look at the screen answers with its elements as text, so a model that sees no
  pictures can still work. A screenshot and a finished run add the picture, and so does
  a step with `then_read` when there is nothing to read. A ref names an element of the
  chat's last read only, and an old one is refused.
- Building runs the project's own scripts, which an agent could have edited. So below
  High the user is asked once for each project folder before an agent does anything in
  the simulator, and the answer holds for every chat there and in its worktrees.
  `simulator-folders.json` keeps the folders by their real path, and Settings lists and
  removes them
  (`simulator.folders.list`, `simulator.folders.remove`). A chat with no folder, and an
  app from outside it, ask each time instead. While a chat plans, at any level, it may
  look freely, and every other step asks for itself. Only the user can answer the card.
- `point_out` puts a short note on an element or an area of the screen. The user answers
  it by pressing it, which marks the same thing for them.
- A chat's simulator is awake while its pane is on screen or a tool uses it, and for half a
  minute after that. Then it sleeps: its apps are stopped where they are (`SIGSTOP`), so
  they take no processor time and go on from there when it is used again. iOS itself stays
  awake and answers `simctl`. While the chat's agent works (`simulator.agents`, which the
  sidecar tells Electron) it sleeps only after ten minutes, as a script may be using it. A
  command of the agent that names the simulator or a tool for it wakes it
  (`simulator.used`). An open pane stops watching once the user has been away from the Mac
  for ten minutes.
- DROIDEX shuts down a chat's simulator, which gives its memory back, when it quits, when
  the chat lets go of it or takes another, and after it slept for an hour, or for ten
  minutes if the Mac was short of memory. During its agent's turn it stays. Starting it
  again tries to open the app that ran on it, but is far more work for the Mac than
  letting it sleep.
- One that is used elsewhere never sleeps: Device Hub or `xcodebuild` runs, another DROIDEX
  uses it, or an app was opened on it in the last ten minutes, by its agent or by somebody
  else who started it. That is looked at every ten minutes, and one that DROIDEX started
  is shut down then, unless another DROIDEX uses it or its agent works. Xcode builds give
  way to everything else on the Mac.
- A simulator that no chat here has used is shut down as well once it has been on for half an
  hour in which no app was opened on it. It is looked for every ten minutes. It stays on
  while Device Hub or `xcodebuild` runs, a process names it, or another DROIDEX uses it,
  which keeps the device's folder open for that long to tell.
- While the chat's simulator is on screen, what the user sends takes a picture of it
  along ([below](#what-a-prompt-carries)).

### Agent screens in the chat

A turn that works in the browser, the simulator or a Mac app gets one card for each
(`src/components/agent-screen/`). The card names the page or app, says what the
agent is doing there, and holds one live screen: a thumbnail while the agent
works, the card's width once the reader opens it, and put away when the agent is
done. A screen that is put away streams and asks for nothing.

- The browser's screen is a bounded stream of the page (`electron/browserPreview.cjs`)
  that leaves the native page and its viewport alone. It is not shown while the
  Browser pane has the page, or once a later turn has begun.
- An app's screen asks the sidecar for a picture after each result
  (`computerUse.picture`). The answer says where the agent last acted, read from
  the element's place at that moment. The screenshots the agent itself takes of an app
  stay in their step's row until the reader opens it.
- Codex's own computer use sends pictures in the transcript, which its card shows.
- `AgentCursor` draws the cursor over a page and over an app's picture, with the
  look, name and motion it has on the desktop. The sidecar sends the look with each
  browser request. The main process says where the cursor goes and what it presses
  or fills, and holds the agent's input until the cursor has arrived, but only
  while the page is in the pane or on a screen.
- `agentName` in the protocol names every agent cursor, in the pane, on a screen
  and on the desktop.

### Renderer child navigation

- The left navigation and `sessions.list` contain parent sessions only.
- The active parent's canonical child summaries appear in the right context panel, including historical and same-role siblings.
- Child selection, readiness, transcript filtering, settings, send, steer, Stop, and interrupt all resolve through one visible target keyed by `parentAppSessionId + childSessionId`.
- A provider runtime identity is never stored as a renderer child key. Historical or unavailable children remain selectable for transcript review while mutating actions stay disabled.
- Clicking an agent anywhere in a chat opens it in the Subagents utility pane, never in place of the chat.
- The Subagents utility pane loads the selected child's history and renders the chat's existing `MessageFeed`, with retry and earlier-message controls. Streaming follows the latest messages until the reader scrolls back; earlier history and resized rows preserve that reader's anchor. Its visible child retains loaded history; leaving the pane releases the inactive transcript window unless that child is still selected in the chat.

### Renderer transcript runtime

- The reload snapshot walks backwards to collect the newest 40 non-transient events before applying its byte budget; saving a short tail does not scan the retained conversation.

- The renderer store exposes one canonical array-shaped transcript per `appSessionId`, backed by immutable 128-event chunks. Streaming replaces only the bounded live chunk; settled chunks remain shared across store revisions, history slices, feed projection, snapshots, and inactive-session caching. The adapter is read-compatible with existing array consumers but rejects mutation.
- Each transcript runtime owns a persistent bucketed event-ID index, native text-item positions by source and kind, first-user pointer, latest child activity by source, and merged child-spawn index. Interleaved deltas update their original message; snapshots replace that item's text. Restored pages reconcile the same identity, preserving a newer live suffix when the page is its prefix. Duplicate checks and child-panel derivations therefore do not scan retained history. Ordered bridge batches still preserve every non-transcript action as an ordering barrier.
- Each transcript write publishes a revision record with its prior revision, prior length, and first changed index. Exact older-page insertion publishes prepend provenance; history replacement, retained-window release, and any uncertain batch lineage publish a reset. Duplicate events do not advance the revision, and session removal prunes the transcript and its revision together.
- `ChatView` derives the visible primary or child transcript and grouped feed through a bounded projector. A proven append rebuilds only the earliest affected user turn, expanding backward when tool-call/result correlation crosses the boundary. Settled visible/feed chunks retain reference identity, and `MessageFeed` memoizes those chunks so a live token reconciles current rows rather than recreating every historical row element. Reset, missed revision, source-length mismatch, selection change, pending-state change, or feed-option change uses the canonical full builder.
- The virtual list updates its find/anchor lookup from the projection's changed suffix at commit; reset and prepend rebuild the indexes. Synchronous height reads cover only new DOM rows and changed feed items. Row ResizeObservers handle later intrinsic changes, and width settling remeasures mounted rows without clearing offscreen sizes. Scroll margin is invalidated by preceding chrome changes, not streamed row growth.
- Spec-path discovery, timeline anchors, final-response markers, entrance keys, and child-session panels consume the same mutation lineage or runtime indexes. Normal live-tail updates inspect only the changed suffix/current turn; older-history prepends may deliberately process the inserted page while retaining the existing suffix chunks and viewport row identities.
- Child or sibling output that is invisible to the selected conversation advances provenance without replacing the visible transcript or feed references. Agent execution, event ingestion, persistence, settlement, and child supervision always continue for inactive or obscured conversations; only derived renderer work is reused.
- The projector keeps at most two inactive feed projections and only when both the complete session transcript and selected transcript contain at most 1,600 events and the retained transcript payload remains below the store's high-water budget. Larger histories remain cacheable only while active and are released from the projector on navigation. Conversation scroll snapshots restore by stable feed-row tail identity, so history prepends and warm switches preserve the reader's anchor without changing row keys.

### Autonomy

- The canonical levels are `off`, `low`, `medium`, `high`, and `bypass`, shared verbatim by the renderer, the bridge protocol, and the sidecar.
- Product modes are Supervised (`off`), Auto-accept edits (`low`), Auto (`medium`), Full access (`high`), and Bypass permissions (`bypass`). Selecting `bypass` requires explicit confirmation in the UI. Existing DROIDEX policy gates (Bot containment, Auto-fix, Project gates, owned MCP policies, and interactive plan/mission reviews) still apply. Claude maps both `high` and `bypass` to `bypassPermissions` (with `acceptEdits` fallback when disabled by settings); Codex maps both to `never/dangerFullAccess`; Devin maps both to `bypass`; Droid runs at native `High` and auto-approves remaining non-owned/non-plan confirmation callbacks under `bypass`; OpenCode auto-approves all non-`spec`, non-owned-MCP ACP permission callbacks under `bypass`.
- Codex uses `untrusted/readOnly`, `untrusted/workspaceWrite`, `onRequest/workspaceWrite`, and `never/dangerFullAccess`. An Auto-fix turn runs at `untrusted` with the sandbox of the chat's level, so DROIDEX answers for each command and `gh` still reaches the network under Full access. Approval requests read the current autonomy, including mid-turn: Supervised asks, edits-only and Auto accept verified workspace file changes, and Full access accepts commands and file changes. Workspace checks exclude `.git`, `.codex`, `.agents`, outside paths, symlink escapes, and wider root grants. Auto still asks for command escalations. Native approval policy and sandbox changes reach the next turn. Downgrades below a running turn’s effective containment level stop that turn when its policy bypasses callbacks (`on-request` or `never`); a status row explains that Codex keeps turn permissions until the turn ends. Callback-enforced downgrades continue without interruption when no higher delegated binding is possible. Voice stays live on a downgrade. Realtime handoffs capture thread defaults when creating their turn, but their notifications expose no bound approval policy or sandbox. The adapter retains the highest autonomy that could have bound a handoff in this runtime. Every running turn uses the more permissive of its recorded policy and this ceiling for containment, including typed starts that Codex may steer into an existing handoff. Current and later turns are interrupted whenever this effective policy can bypass callbacks and exceeds the latest choice. Settings acknowledgements and turn completions do not clear this ceiling; until Codex exposes a provable binding, reopen the chat runtime at the lower level to resume work. Callback-enforced voice downgrades continue without interruption. A voice stop that misses its deadline retires the runtime. The next prompt starts at the new level.
  Codex 0.161.0 does not provide an ordered permission cutoff for live voice. The [submission loop installs settings and emits the applied event](https://github.com/openai/codex/blob/rust-v0.161.0/codex-rs/core/src/session/handlers.rs#L543), but a [separate realtime fanout admits handoffs directly](https://github.com/openai/codex/blob/rust-v0.161.0/codex-rs/core/src/realtime_conversation.rs#L1743). Admission [captures settings before awaited turn construction](https://github.com/openai/codex/blob/rust-v0.161.0/codex-rs/core/src/session/turn_context.rs#L1226), and a [spawned regular task emits the start event](https://github.com/openai/codex/blob/rust-v0.161.0/codex-rs/core/src/tasks/regular.rs#L51). An old-binding `turn/started` can therefore follow the new settings notification. The [per-thread listener forwards events sequentially](https://github.com/openai/codex/blob/rust-v0.161.0/codex-rs/app-server/src/request_processors/thread_lifecycle.rs#L302) through the [same outgoing queue](https://github.com/openai/codex/blob/rust-v0.161.0/codex-rs/app-server/src/outgoing_message.rs#L761); this preserves emission order, not binding order. The [settings notification reads current defaults](https://github.com/openai/codex/blob/rust-v0.161.0/codex-rs/app-server/src/bespoke_event_handling.rs#L1234), discarding the applied event's snapshot. A no-op `turn/settings/update` replies from the submission loop without joining realtime admission, and empty `turn/steer` can report no active task while a turn is being constructed. Neither is a containment fence; neither can change approval policy or sandbox. Clearing containment without reconnecting voice requires an upstream admission fence or turn-bound permission fields on `turn/started`.
- Claude applies `setPermissionMode` to the live query. Its tool callback also reads current autonomy while the control request is in flight; Spec review and Auto classifier refusals still ask. Automatic callback grants recheck the effective level after awaiting; an intervening revocation asks for approval.
- Droid applies `updateSettings({ autonomyLevel })` to the live session. It maps `off` and `low` to native Off; the low callback reads current autonomy and accepts only batches consisting entirely of edit/create/patch requests. Medium and High retain native safety checks. Resume reapplies the canonical app selection before any turn.
- Permission semantics revision 1 upgrades pre-parity state once: Claude low/medium become off, Codex low/medium become medium, Droid values remain unchanged, and the provider-neutral saved default becomes off. Canonical history and app-owned transcript settings carry revision markers so reconciliation cannot restore old meanings. Automation stores in this implementation are Droid-only and retain their levels; their revision is persisted before scheduling. The transition is tracked by parity contract brief 13; remove the old-revision conversion when support for pre-parity stored state ends. No harness-owned files are rewritten.
- Every `session.create` carries an explicit autonomy snapshot. The sidecar fails fast when it is missing instead of falling back to provider or factory defaults.
- The application default (Supervised on first run) is persisted by the renderer and edited only in Settings → Configuration. The composer drafts a per-session override from that default; the draft resets whenever the create target changes.
- Plan approvals with a selected autonomy use the same persisted autonomy setter as ordinary settings changes, across providers. The level is applied and recorded while still in Spec; only success permits the Spec-to-Auto transition and approval settlement. A failed change declines the plan. Approvals without a selected level retain the current autonomy.
- Live autonomy changes use `session.updateSettings`, with provider-owned native write ordering independent of turn and model settlement. A combined update starts both changes together, so autonomy does not wait for model settings; Codex serializes all full thread-settings writes to keep a rejected level out of later writes. Downgrades revoke local callback and shared MCP permissions before native acknowledgement and stay at the safer level if the write fails. Each provider session owns the latest autonomy choice and at most one native write. Pending choices coalesce: only the newest choice is dispatched after the current write settles, including after a failure. A refused write retries the current choice once; a finally refused escalation resets the latest choice to the confirmed level so ordinary prompts cannot retry it. A successful obsolete grant interrupts execution before the repair write, closing the runtime if interruption fails. A failed native revocation reapplies the provider’s containment rule; Codex interrupts only turns that may bypass callbacks and keeps voice live. Failed interruption or continued refused revocation closes the provider runtime through ordinary retirement. New turns wait until the native setting matches the latest choice. Escalations grant access only after native acceptance. Shared MCP approvals read the provider’s current local policy and recheck it after checking unattended-session status. Callbacks use the lower of the latest choice and confirmed level, so downgrades revoke access immediately and unconfirmed escalations cannot grant it. Scheduled delivery, Claude turn starts, and runtime retirement account for both changes until they settle. The composer shows the requested level immediately with a pending indicator. Autonomy commands and their `session.autonomy_update_applied` or recoverable `session.autonomy_update_failed` settlements carry a `requestId`; only the latest request settles the indicator. Summary updates and older failures keep newer changes pending. Failures show the safer level after settlement. A settlement that lands after close or provider replacement is discarded. Runtime replacement clears every pending autonomy request that was not resent, including requests for chats absent from the live snapshot. Turn settlement never restores a turn-start autonomy snapshot.
- A chat's model and effort change through the same command. Each change carries a `requestId`; the renderer shows the choice immediately and keeps it until `session.model_update_applied` or a recoverable `session.model_update_failed` for that request settles it, so rapid follow-up changes are never overwritten by an earlier confirmation.
- Claude chats may choose `contextWindowTokens` (200000 or 1000000). Omission keeps the provider default. It is distinct from the observed `maxContextTokens`.
- The Claude catalog lists exact versions. The probe passes the versions DROIDEX knows to the CLI through its `modelPicker` setting, and the CLI answers with its own lineup, by family alias, followed by the versions that lineup leaves out. `claudeCatalog` turns each row into the exact version it resolves to, so a model released after this build appears as soon as the CLI knows it, and drops the GPT and Grok rows a gateway adds. A cloud backend (Bedrock, Vertex) lists its own ids, so the versions DROIDEX asked for are left out there.
- Claude chats, new or reopened, save the exact version they run, so a release never moves them. Ids saved earlier as a family (`opus`) or with the `[1m]` suffix stay readable: `catalogModel` finds their row wherever a saved id is looked up, through the family name that `ModelInfo.alias` gives the current version. Opening the chat saves the exact id, and pins the 1M window when the saved id carried the suffix or the CLI default it runs on asks for that window. A chat that moves to a version its pinned window is too large for, by choice or by a harness fallback, is pinned to 200K in the same change.
- `[1m]` is how the CLI names a model's extended-context variant. No published id or name carries it: the row keeps the suffixed id in its internal `resolvedModel`, and the default model resolves past the suffix to the row the picker lists while the suffixed id is what reaches the CLI. `ProviderStatus.defaultContextWindowTokens` reports the window that default runs on.
- A model may run 1M exactly when the CLI's rows or the version list DROIDEX passes it spell its id with the suffix, which is also the id the CLI is launched with; DROIDEX never builds a suffixed id neither contains. The same rule fills `ModelInfo.maxContextTokens` for Claude rows (1000000 or 200000), so the window menu never offers what the adapter would refuse. Until the CLI has answered, that version list alone stands in for the catalog.
- A window change waits for the active turn and invalidates the observed capacity. The next prompt the user sends finds the runtime stale, releases it the way an idle runtime is released, and reopens the same session identity with the accepted preferences. While that takes place the chat has no runtime to queue on, so that prompt, what was queued behind it and whatever is sent meanwhile wait in one list owned by the relaunch, in the order they were sent; the first starts the turn on the new runtime and the rest become its queue. A Stop empties the list, a discarding close removes it. A scheduled prompt that fires first keeps the runtime it reserved. A model change that leaves the chat at 200K reaches that runtime at once, so a Project lead's next wake runs the model its chat names. A chat on the default model that pins no window launches the id the CLI's own default would, suffix included. Sending a preference the chat already has changes nothing.
- `SessionLifecycle` counts the Stops and discarding closes of each chat. A prompt that was accepted but has not started its turn compares the count it was accepted at after every wait, so a Stop takes it back even while the chat has no runtime to interrupt (a resume or a relaunch in flight). A send that finds its runtime released reopens the chat instead of being dropped. The 200k choice removes the model suffix and sets `CLAUDE_CODE_DISABLE_1M_CONTEXT=1` only in that child environment. The 1M choice uses a catalog-listed variant or a catalog-declared native 1M model and removes that override. Unavailable choices fail visibly. [Claude's model configuration](https://code.claude.com/docs/en/model-config#extended-context) defines these launch controls.
- Claude result usage supplies the main conversation model's effective capacity. Capacity belongs to the chat, so two chats on one model can report different limits and a limit-only update still publishes. Codex has no context-window selector in this contract.
- The default model and effort for new chats are app-owned, one per harness, stored in renderer preferences. Unset fields fall through to the harness's own default; the CLI and SDK settings are never modified.
- The Droid model catalog is the `availableModels` list a Droid session reports on init: the account's live catalog, Auto and Factory-hosted models included. `droid exec --help` lags it and only stands in until a session reports, so when no session has, the sidecar opens one catalog session to read it. `DroidModelCatalog` caches the result per CLI path in `~/.factory/droidex/model-catalog.json`, and every created or resumed Droid session refreshes it.
- DroidProxy setup runs on demand from Settings. The sidecar verifies and quarantines the downloaded macOS app, applies enabled proxy models through an atomic Factory settings write with a unique backup, invalidates the prior session model catalog, and opens a fresh catalog session for the picker. Provider status checks run on request and when DROIDEX regains focus; there is no background poller. Launch resolves the app serving port 8317 so duplicate installations do not open the wrong copy.
- Child sessions report their confirmed effective autonomy only while their runtime is live. It is read from the provider init result, never persisted, and never inherited from the parent; historical or unopened children report none and the renderer labels them provider managed.

### Harness CLI updates

Devin runs `devin acp` over stdio through the official ACP SDK. Resolution uses
`DEVIN_PATH`, then PATH, then `~/.local/bin/devin`, `/opt/homebrew/bin/devin`
and `/usr/local/bin/devin`. It uses the CLI's existing login (`devin auth login`):
the sidecar reads the key that login stored in Devin's `credentials.toml` and passes
it to ACP `authenticate`; with no stored key the probe and sessions report Devin as
signed out. The probe discovers models from a temporary ACP session's model config
options, then deletes and closes that session. The ACP session id is `providerSessionId`;
resume starts a fresh process and loads it without replaying history into
DROIDEX's app-owned transcript. In-app MCP servers use the existing per-session
loopback HTTP endpoints. Filesystem client capabilities are not advertised.
Devin's `usage_update._meta` reports inference input/output counters under
`cognition.ai/inputTokens` and `cognition.ai/outputTokens`. The adapter accumulates
these into runtime totals, retaining them across context-only updates and turns;
load-time replay is suppressed. Resume seeds the saved usage offset through the
same lifecycle path as Claude, so a fresh accumulator cannot erase historical spend.
Cache reads and writes are already included in
input, not extra spend. The [public Devin ACP trace](https://github.com/zed-industries/zed/issues/61810)
shows consecutive inference counters and their cache subsets. The live usage
contract has no separate cache or cost fields. Optional ACP prompt-response
usage has no verified Devin semantics and is not added to these notifications.
No CLI or ACP account plan-limit reader is exposed; account meters remain unavailable.
ACP client terminals run shell commands in session-owned sidecar processes,
with bounded output, cwd/environment support, separate kill/wait/release, and
cleanup on interrupt or close. A small live group owner retains each terminal
until ACP release and signals only its own group, never a cached PGID. Session
`onProcessRootsChanged` snapshots report these additional work roots to
`SessionLifecycle`, which tracks them alongside the provider through the shared
process monitor. Unreleased terminals therefore prevent idle retirement, and
their owners and observed descendants enter the restart journal's identity-checked
reaping path. Closing a runtime detaches the subscription before awaiting provider
closure and releases tracked roots after the processes close. Terminal references stream output
into existing command transcript rows, not the utility-pane PTYs. Native
subagents share the parent's ACP connection: their agent ids
are provider identities resolved to app-owned logical children. Child text,
thinking, tools and completion summaries use child-owned transcripts, including
between parent turns; approvals remain parent-scoped and retain the native tool
context. Model-less child observations await exact model metadata before admission.
Conversation copies are seeded with the same transcript context as a chat branched to
another harness (`branchConversation`): up to 60,000 characters holding the first
request and the newest messages, none of them cut, with a note where earlier ones are
left out. In a branch the note names the source for `session_history`, where the
harness has the session tools, and the files the chat's edits changed follow. Copies
start idle, without sending a prompt.
Primary Devin turns stamp a shared fork point on their text, thinking and tool
records, so a selected answer includes the entire turn and excludes later turns.
The provider creates a persisted ACP session with `cognition.ai/persistOnCreate`
and saves pending context under `provider-sessions/devin-fork-seeds/`. Resume loads
that context; dispatch consumes it synchronously immediately before the first
prompt, so Stop while configuration is pending does not consume it. Later turns
and resumes never resend consumed context. This is transcript context, not a
lossless copy of Devin's hidden native state. `DevinProvider.fork` prefers native
whole-session forks when `sessionCapabilities.fork` is advertised; transcript
turn points are not ACP cursors, so cut-point copies remain seeded. Missing or
empty source transcripts fail before a copy is created. Usage meters are unavailable,
and steering queues for the next turn. Spec maps to `plan`; Auto maps autonomy off/low to `accept-edits`, medium
to `smart`, and high to `bypass`. Devin has no mode that asks before edits.
Always-allow grants are scoped to the tool identity and exact ACP action payload;
plan exits and requests without raw input cannot create reusable grants.

Each harness has one definition, in `packages/protocol/src/harnesses.ts`. One whose
`runtime` is `acp` has no provider of its own: `AcpHarnessProvider`
(`sidecar/src/providers/acp/`) runs it from that definition and from what the CLI
answers to `initialize`. [Adding a harness](adding-a-harness.md) covers both.

OpenCode runs `opencode acp` over stdio through the official ACP SDK. Resolution uses
`OPENCODE_PATH`, then PATH, then `~/.opencode/bin/opencode`,
`/opt/homebrew/bin/opencode`, `/usr/local/bin/opencode` and
`~/.local/bin/opencode`. Windows npm `.cmd`/`.bat` shims are invoked through
`cmd.exe`; a candidate that cannot start or exits before answering `initialize`
falls back to the next executable candidate, while authentication and protocol
failures do not. The CLI owns account sign-in. DROIDEX does not authenticate
eagerly; an ACP `-32000` authentication failure becomes the actionable instruction
to run `opencode auth login`.
The probe parses the bare `opencode --version` output, opens a scratch session,
publishes its advertised commands, reads the ACP model config and any effort
config, and enriches that catalog with context, cost and reasoning-variant
metadata from `opencode models --verbose` when the CLI provides it. The ACP
session id is `providerSessionId`; resume uses `session/resume` or
`session/load` without replaying history into DROIDEX's app-owned transcript.
In-app MCP servers use the existing per-session loopback HTTP endpoints when
HTTP MCP support is advertised; SSE MCP servers are likewise accepted only when
that capability is advertised. Spec maps to `plan` and Auto to `build`; model
and reasoning-effort changes are applied through the ACP `model` and `effort`
config options when those options are advertised. `OpenCodeProvider.fork` uses
native `session/fork` only for whole-session copies. Checkpoint-scoped copies
create a fresh `session/new` and seed the source transcript on their first
prompt through `sidecar/src/providers/acp/acpForkSeed.ts`, as an embedded resource when advertised
and otherwise as inline text; the seed is consumed synchronously immediately
before dispatch. Missing or empty source transcripts fail before a copy is
created. OpenCode 1.18.30 exposes no mid-turn steering: `steer()` returns
`false` and callers requeue the message for the next turn. Account plan-limit
meters are unavailable.

- DROIDEX runs the Claude Code, Codex, Devin and OpenCode CLIs but does not ship them. The sidecar's `HarnessCliInstaller` (`sidecar/src/providers/harnessCli.ts`) resolves each binary the way its provider does, follows it to the real file, and reads the owning installer from that location: a Homebrew `Caskroom`/`Cellar` path updates with that prefix's `brew upgrade`, a global `lib/node_modules` path with that prefix's `npm install --global <package>@latest`, and anything else with the CLI's own update command (`upgrade` for OpenCode). Homebrew Devin installs use `brew upgrade --cask devin-cli`; native Devin installs use `devin update`. The Codex CLI bundled inside `ChatGPT.app` is found last, after PATH, and is left to the ChatGPT app to update. An updater writes its output to a temporary file and runs in its own process group, so quitting DROIDEX mid-update cannot leave a package manager half-done.
- `harness.cli.install` installs a missing CLI through one of its documented installers (Claude Code: install script, Homebrew cask or npm; Codex: Homebrew cask or npm; Devin: install script or Homebrew cask `devin-cli`; OpenCode: install script, Homebrew formula `anomalyco/tap/opencode-v2` or npm), streams `harness.cli.install.progress` lines, ends with `harness.cli.install.done`, and then reports and re-probes providers so onboarding sees the new binary. Script installers download successfully to a temporary file before executing it.
- `harness.cli.check` answers with `harness.cli.report` (path, install source, version, and whether an install or update is running or the last update failed). `harness.cli.update` runs one update per harness at a time, emits `harness.cli.update.done` with the before and after versions, and then re-probes providers so a newer CLI's models appear without a restart.
- The renderer updates all four CLIs once per launch unless Settings → Setup & updates turns that off (`harnessCliAutoUpdate` in onboarding state), and toasts only a changed version or a failure.

## Performance instrumentation

Perf phase 0 (#116) instruments the full event path — provider event →
normalized → persisted → transport → renderer receive → store commit → next
paint — and provides a deterministic replay harness for validating every later
performance change.

### Sidecar hot-path metrics

- `sidecar/src/telemetry/hotPathMetrics.ts` records always-on stage
  histograms (`normalize`, SQLite `persist`, `emit` dispatch, `transport`
  fan-out, coalesced-delta batch sizes), transport byte rates, event-loop
  delay, process CPU/memory, and resource gauges (live sessions, child
  agents).
- `sidecar/src/bridgeServer.ts` owns the authenticated WebSocket fan-out and
  the token-gated HTTP routes. `GET /perf/metrics?token=<BRIDGE_TOKEN>`
  returns the current snapshot as JSON for live diagnosis and for the harness.
- The sidecar entry (`sidecar/src/index.ts`) enables the collector at
  readiness and samples `SessionManager.resourceCounts()` for the gauges.

### Ordered bridge transport

The sidecar assigns process-generation sequence numbers at the single outbound
bridge boundary and groups ordinary events into short bounded batches. Only
replaceable session/context telemetry can collapse, and never across a
non-replaceable event. Approvals, questions, errors,
lifecycle boundaries, history responses, and turn settlement flush immediately.
Each event is serialized once at enqueue; byte accounting, batch assembly, and replay reuse that snapshot.

Renderers must advertise bridge protocol 9, apply one wire batch as one
ordered store transition, and reconnect with the last processed generation
and sequence. Invalid batch envelopes or ordering require a fresh cursor;
invalid events are dropped with payload-free warnings while valid events apply
in order and the cursor advances through the entire batch. Same-generation
reconnects replay the retained buffer. A new
process generation or a replay gap delivers a compact `bridge.snapshot` of
live sessions, runtime state, and the authoritative agent-process map instead
of a hard resync; `bridge.reset` is reserved for an invalid resume cursor.
A page that connects without a cursor, such as a reloaded window, gets a
snapshot too, but takes only the approvals, questions, and secret requests that
are still waiting from it and asks for the rest itself.
Each renderer page also sends a stable page ID across socket reconnects. Voice
sessions owned by a disconnected page stop after a ten-second reclaim window;
a reload creates a new ID because its WebRTC peer is gone.
Electron owns sidecar health
(`starting`, `healthy`, `degraded`, `restarting`, `recovery-required`,
`stopped`) and bounded restart; `GET /health` is a cheap liveness probe, not a
death signal while the process is still alive. A missed or slow `/health`
while the child is still running is `degraded`; only a real process `exit`
restarts. The probe does not sample event-loop delay. Production leaves the
10 ms histogram off; support can arm it for the rest of that sidecar process
with `GET /perf/metrics?token=…&eventLoop=1`. Clients using another protocol
version are rejected instead of entering a compatibility path. The sidecar
retains a bounded same-process replay window and terminates clients whose
socket buffers cross the hard ceiling.

### Renderer metrics

- `src/lib/rendererPerf.ts` measures bridge receive → store commit → next
  paint per event batch, the age of `event.appended` messages at socket read,
  long tasks (`PerformanceObserver`), the mounted grouped feed-row count
  (reported by the feed), and full, incremental, cached,
  or invisible feed projection work with rebuilt/reused event totals.
- The snapshot is available in the console via
  `window.__droidexPerf.getSnapshot()`.

### Conversation find and range copy

Virtualized conversation rows are not a searchable or selectable document.
In-conversation find (Cmd/Ctrl+F) and range copy read retained feed state, then
scroll with `ConversationListHandle.scrollToRow`. Match counts say "in loaded
history" when older pages remain on disk, and find offers to load them instead
of reporting a silent miss. Find does not raise overscan or remount the
transcript.

### What a prompt carries

A draft holds its words, attached files, long pasted texts and Library files apart, and
sending joins them. Files travel as `@path` mentions. A paste of 25 lines or 2,000
characters is kept beside the draft (`pastedTexts` in the draft store) and sent whole
after the words as a `<pasted-content>` block (`src/lib/pastedText.ts`), numbered when the
text itself holds the closing tag. A quote, a part of the chat the prompt replies to, is
kept the same way with `quoted` set and travels as a `<quoted-text>` block, followed by a
`<reply-to-quote>` block when the user answered that quote in particular. Any transcript
under a `ChatDraftContext` can be quoted from by selecting words in it (`QuoteSelection.tsx`),
and the quote lands in that chat's own draft. Library files travel as `<library-artifact>` tags in the
visible prompt plus `libraryAttachments`, the exact versions, on the command.

The sidecar resolves those versions and appends their paths for the harness in an
`<attached-library-files>` block (`turnAttachments.ts`). While the chat's simulator is
showing, it also asks Electron for a picture of it, for a prompt, a design prompt and a
queued one alike (`SessionSimulator.sendWithPicture`). The harness gets the picture beside
the text, and a `<simulator-screen>` block says what it is. It stays in memory, a prompt
waits at most two seconds for it, and one that fails is left out. The composer says that
the picture goes along; removing it there sends the prompt with `withoutSimulator`. A
slash command takes none, since the harness would read the block as its arguments. A
stored prompt is replayed without either block. The renderer reads the other blocks back in one place,
`src/lib/promptContents.ts`, so sent, queued and scheduled prompts show the same cards and
"Edit in composer" returns each part to where it came from.

### Skills in a prompt

Text is a skill only when it names one. A skill or `/visualize` picked before any
words is staged as a chip and leads the prompt. Picked after words, it stays where it
was written, as its name in inline code (`` `/review` ``): the draft and the sent
message draw that as the skill's chip, and the harness reads the sentence as it was
written. A path, a pasted slash and a word the menu was closed on stay plain text.
`src/lib/composePrompt.ts` owns the format in both directions. A skill its author
closed to the model (`disable-model-invocation`) runs only when it leads the prompt,
and no harness catalog marks one.

### Inline visualizations

An agent shows a visual by writing HTML in an `app` fence. `VISUALS_GUIDANCE`
(`sidecar/src/sessionGuidance.ts`) tells it so once per chat, in the system prompt
or, for a harness without one, beside the first request. Project agents and Design
chats have briefs of their own and do not get it. `/visualize` asks for a larger
App and adds the longer guidance in `sidecar/src/appPrompt.ts` to that one prompt.

While the model writes a fence, its markup is drawn as it arrives, in a sandboxed
frame whose policy runs none of the App's scripts. A half-written tag, script or
table row waits until it is whole. The drawing stays up until the finished App
reports its height, then gives way to it.

A block in `<div class="ui">` needs little CSS of its own. When an agent leaves that
wrapper out but uses its names, the page itself stands in for it.
`src/components/appBlockKit.ts` styles its rows, cards, stats, badges, tables and
controls from the theme colours, and draws each `<table data-chart="bar">` or
`<table data-chart="line">` as a chart, in the drawing and in the finished App
alike. The table stays in the page for screen readers. Columns that share a unit
share a scale, up to three; others get a chart each. Milliseconds and seconds, or
kilobytes and megabytes, are converted. A table whose cells cannot be compared is
shown as a table. The class names are a contract with `VISUALS_GUIDANCE`, so change
both together.

Droid has a `visualize` skill of its own, about 8,000 tokens long, which it offers
the model in a note when a chat is reopened. The last line of `VISUALS_GUIDANCE` asks
for an `app` fence instead, unless the user names the skill. `/visualize` is DROIDEX's
command, but Droid loads its own skill on it, so every prompt sent to Droid has it
escaped.

That skill writes `<droid-visualization>` tags instead of a fence. The sidecar puts an
`app` fence around them (`sidecar/src/droidVisuals.ts`), in streamed and in stored
replies alike, so the rest of the app sees one kind of visual.
`src/components/appBlockDroidKit.ts` gives the frame the `--vis-*` colours, the
`vis-*` classes and the `window.vis` chart helpers that the skill promises the model.
Those names are Droid's, so a new Droid version can add to them.

A `<button data-prompt="...">` puts its words in the message box of its own chat and
never sends them. They arrive over a private port that the frame hands to the host
before any of the App's scripts run (`droidex:prompt-port`), and only a real click
uses it, so a script cannot fill the message box. The host cuts the words at 2,000
characters. The words follow what is already in the draft,
and a second pick from the same App replaces the first unless the user edited it.
Completed fences render directly in the conversation, including restored history;
incomplete source never executes. The conversation virtualizer owns their lifetime, so controls
reset when a visualization is unmounted and later revisited.
Failed Apps in the primary chat offer Auto-fix. A click sends
`session.repairApp` with the exact source and runtime error, without changing
the composer draft. The sidecar places the source in the private App guidance,
so the chat and restored history show only the short request and its error.
The action waits for the git baseline, then rechecks the session, runtime, and
busy state before sending; read-only transcripts do not expose the action.

Each visualization runs in an opaque-origin `allow-scripts` iframe. CSP allows
Google Fonts stylesheets (`fonts.googleapis.com`) and fonts (`fonts.gstatic.com`),
plus scripts, styles, fonts, images, and component asset fetches from
`cdn.jsdelivr.net` and `cdnjs.cloudflare.com`. These external requests expose
normal network metadata to those providers; generation guidance forbids sending
private chat data and asks for pinned versions and offline fallbacks.
Other subresource destinations, workers, nested frames, plugins, and form
submissions remain blocked. The iframe has no parent-document, storage, Node.js,
or Electron access. Its transparent document supports separate diagrams, cards,
and controls without an enclosing host surface. Content measurements resize the
frame in both directions.
The host fits content to the frame width without help from the App: an SVG
with numeric `width`/`height` and no `viewBox` gets a matching `viewBox` so it
scales instead of cropping, and content wider than the frame is scaled down
with CSS `zoom` (to a 0.7 floor, past which the frame scrolls sideways).
A hover or focus control opens the visualization full screen. The same frame
node moves into the top layer as a `popover` (moving the node would reload the
App, and transformed transcript rows break `position: fixed`), while its row
keeps the inline height. Escape, the close button, or a backdrop click returns
it inline; Escape inside the frame reaches the host as `droidex:escape` unless
the App prevented it.
The iframe and document share a color scheme to prevent Chromium from painting
an opaque background; theme changes update CSS variables without reloading.

The local `window.droidex` toolkit provides `renderMath`, `renderAllMath`, a
read-only live `theme`, and `createCanvas(target, draw)`. The canvas helper
handles CSS sizing, pixel density (capped at 2), resize/theme redraws, and
cleanup. Its callback receives `{ context, width, height, pixelRatio, theme }`
in CSS-pixel coordinates; the returned `redraw()` and `dispose()` handle data
changes and removal. Custom drawings can listen for `droidex:themechange`.
Math uses the host's local KaTeX renderer and returns MathML, without external
fonts or scripts. Generation guidance includes pinned Chart.js, ECharts, D3,
and Mermaid entry points, their sizing and cleanup requirements, and CSP
constraints. Apps load these libraries on demand from the approved CDNs rather
than accessing the renderer's modules. Library-owned canvases must not also
use `createCanvas`.

### Canvas storage and bridge

`CanvasWorkspace` owns the durable manifests, source revisions, attachments and
serialized commits. Opening canonicalizes the physical Canvas root and claims
its SQLite writer lease before loading heads or sweeping temporaries. Linked
roots therefore share one writer, even across separate profiles. A live owner
refuses a second open with `storage_failed`; an atomic lease transaction
reclaims only an owner whose process is known to have exited. Malformed leases
or uncertain process liveness are refused rather than guessed. Close rejects
queued commits and new mutations immediately, independently of active I/O.
It still waits for admitted staging and active durable writes before releasing
the lease; a failed open releases it too.

A Design draft sends its canvas intent and durable create mutation ID in
`session.create`. Canvas intent establishes `sessionPurpose: 'design'` before
the provider and per-session tools start. Purpose is stored in the session
summary and restored on resume and provider replacement. Resume, historical
compaction and startup adoption wait for boot history reconciliation before reading
canonical metadata, so native-file classification cannot overwrite the app-owned
purpose. A close during readiness cancels admission even before the stable identity
is available; pending readiness still reserves scheduled runtime capacity. An
app-owned chat with a missing or incomplete provider conversation refuses resume
or compaction with recovery instructions and retains its metadata; it is never
reopened as a fabricated Chat.
Design sessions run
in the user's project folder, with that folder framed as read-only context
unless the user explicitly requests repository edits.
The sidecar composes project membership and Canvas attachment
in `beforeFirstTurn`, after registering the chat and before `session.created`
or the first prompt. New canvases and saved-canvas attachments share this path;
a failed attachment fails the session open and releases its runtime. The first
turn therefore leases the committed attachment. Resume publication, typed sends,
voice starts and delegated turns wait on the same pending create; compaction
cannot replace its provisional provider. Every admission rechecks the captured
runtime before applying results. Admission applies the latest pending delegated
state before typed work starts; delegated notifications cannot settle a running
typed turn or advance its queue.
Closing cancels that create before cleanup. The Canvas queue releases cancelled
work that has not started, independently of unrelated writes. Canvas checks the
captured runtime generation before each attachment write, and close drains only
this create's started commit before a replacement can register. A write still
draining after five seconds emits an actionable diagnostic; its fence never
times out. Already-published boards remain durable.
The renderer keeps unsent `canvasDraft` separate from submitted
`canvasChatRequests`, which only track
chats whose panes need opening. The lazy bootstrap reads the committed attachment
and opens the pane. Explicit pane creation and
attaching an existing chat remain Canvas bridge actions with durable replay.

The Canvas bridge owns watches by renderer page. Unsubscribe and page loss
remove watches synchronously. Removing the last pane watching a canvas cancels
its queued and running builds through `cancelCanvas` only when `CanvasScopes`
holds no active turn lease for that canvas. Accepted builds remain wanted while
an agent turn owns the canvas, even with its pane closed. Cancellation leaves
another watched canvas and another pane on the same canvas alone.
A subscribe captures its own subscription identity before awaiting storage.
Unsubscribe, page loss or a replacement subscription invalidates that identity,
so a late answer cannot reinstall a watch or schedule rebuilds for a closed pane.
Artifact reads capture the current subscribers and turn leases before awaiting
storage. A cache miss admits a rebuild only if a captured subscription or a
captured turn lease covering the design is still current after the read.
Replacement panes and turns cannot revive an abandoned read. Reads without a
live owner can still serve cached artifacts but admit no recovery work.

Canvas compiler slots stay occupied until their worker threads have exited.
A worker error or a failed message retires the same thread; new compile or edit
requests wait for its exit and recheck cancellation and final shutdown before
starting a replacement. A shutdown acknowledgement or a requested termination
cannot release capacity; only the thread's exit does. Shutdown revokes
turn and watch authority and closes workspace publication synchronously before
awaiting process and storage cleanup. Already-renamed durable mutations finish
successfully; build publication checks the captured job at the final manifest rename.

### Canvas agent tools

Each chat gets one local `droidex-canvas` MCP server with fifteen tools:
`canvas_read`, `canvas_source`, `canvas_view`, `canvas_create`, `canvas_write`,
`canvas_edit`, `canvas_arrange`, `canvas_remove`, `canvas_annotate`, `canvas_export`,
`canvas_import_image`, `design_system_read`, `design_system_save`,
`design_system_apply` and `design_system_check`. They are grouped by what they touch
(`canvasMcpBoardTools.ts`, `canvasMcpFrameTools.ts`, `canvasMcpImageTools.ts`,
`canvasMcpDesignSystemTools.ts`, `canvasMcpAppTools.ts`) over one shared context
(`canvasMcpContext.ts`). `design_system_check` needs no canvas: it holds the source
under the chat's project folder (`src/`, bounded in files and bytes, never through a
link) to the kit version the folder's `design-system.json` names, under the `guide`
rule, in a one-off compiler process (the TypeScript parser stays out of the main
sidecar), and refuses a chat whose folder has none or names Auto.
Annotations are the board's own layer, versioned apart from frames; `canvas_read` relates each one to the frames it is
over, near or points at, and an agent may change only the annotations its chat drew. `CanvasTurns` mints a scope when a turn starts.
Every tool takes an optional `scopeId`, and `canvas_read` returns none, so an agent
never handles scope IDs: a call without one binds to the chat's newest live lease (a
steer's, once there is one) when the call arrives. On the Droid, OpenCode and Devin
loopback a call arrives when it runs, not when the model made it, so a late call could
otherwise land in the next turn, after Stop or Send now, or under a steer's lease.
A mutation that names no scope therefore acts only under a lease `canvas_read` has
answered (`canvasMcpContext.ts`); under any other it returns `scope_expired` with the
next step `Call canvas_read, then call again.` Claude's `PreToolUse` hook names a scope
on every canvas call, the lease live when the model made it, and Codex dynamic tools
refuse a call from an earlier turn. Unknown IDs and IDs issued to another chat return
`invalid_input`; known revoked IDs return `scope_expired`.
`CanvasTurns` retains issued IDs and their chat owners for the live provider era,
without retaining revoked scope payloads. `endSession` drops that chat's issued
IDs, so requests naming its closed era return `invalid_input`. A call naming no
scope between turns has no lease and returns `scope_expired`. Named leases expire
when their turn or provider ends.

Every refusal answers one envelope, `{ ok: false, code, message, next }`
(`canvasMcpValidation.ts`). `next` is the step the agent takes to recover: the
code's default, unless the throw site names a better one in `canvasError`'s details,
as a build report's `next` is the step after a build.

Frames stack in manifest order, back to front, and the board paints them in that
order. The Layers panel's `canvas.reorderFrames` replaces the whole order and is
refused with `revision_conflict` unless it names exactly the canvas's frames;
`canvas.setFrameHidden` compares the frame's manifest version as a rename does.
A hidden frame leaves the board's drawing, reading order, focus, picking and
selection, but stays in the Layers panel and the agent's model: `canvas_read`
marks it `hidden: true`, and every agent tool still reads and writes it.

`designSessionGuidance.ts` owns the concise Design brief. Droid receives it
through process-local `exec --append-system-prompt`, Claude through the
`claude_code` preset's system-prompt append, and Codex through native thread
developer instructions on start and resume, appended to the effective configured
developer instructions for that project. The Canvas MCP initialize result carries
only concise tool discovery and scope recovery instructions for Design sessions.
Codex dynamic tools do not initialize
MCP; Droid's measured MCP path did not demonstrate instruction delivery, so each
provider's native channel owns framing. Framing is never injected into user prompts,
normalized conversation events, or DROIDEX history/export; model-generated quotations
may remain in conversation content. Provider-native logs may retain their model context. This is workflow guidance, not a filesystem
sandbox: ordinary provider permission and autonomy controls still apply, and an
explicit user request may authorize repository edits.

Read replies revalidate that lease after awaited work. Mutation owners check it
at publication; a mutation already published durably returns its receipt even
if shutdown revokes the turn while the final flush finishes.
`design_system_apply` validates source token mappings after replay and revision checks.
A validation refusal has no publication receipt, so its diagnostics revalidate
the captured lease before delivery. Authored kit saves cannot claim source-owned
provenance.
`canvas_read` lists a page of frames with each one's build report (`offset` and `limit`
page larger boards), `canvas_source` reads a revision's files
or the lines that write one picked element, and `canvas_view` captures one to four
frames beside their build reports. `canvas_edit` makes one text or style change to an
element the user picked for the turn, through the pane's element-edit owner
(`canvasElementEdit.ts`); the pick names the revision the user saw, so `canvas_edit`
works only until the frame changes; after any change to it, use `canvas_write`.
`canvas_remove` removes frames the lease may change, with the tombstone the pane's
removal leaves, but no Undo reaches the user, so it is the one canvas tool DROIDEX
does not approve by itself (`canvasMcpNames.ts`): the chat's approval rules decide.
`canvas_write` refuses a tree that cannot be a design (`designEntry.ts`: no `main.tsx`,
or an HTML page in its place) before staging a revision, then waits
for that revision's build, at most the build deadline plus queueing, and answers a
compact report: status, diagnostics with file and line, the last working revision and
the next step. The compiler also fails a design that renders a component or calls a
hook it never imports or declares.
Once a design bundles, `designSystemAdherence.ts` reads its own files, never the
kit's, for hard-coded colours (hex, colour functions, named colours, Tailwind palette
and arbitrary colour classes), font families the kit does not provide, and a design
that uses none of the kit's primitives; a `--ds-*` token set in source is an override,
noted once. The canvas manifest's `designSystemAdherence` rule (`off`, default `guide`,
or `strict`) is set by an attached chat with `canvas.setDesignSystemAdherence` and
reported in `CanvasSummary`; a change rebuilds every frame with source, and a cached
outcome holds only under the rule it was built with. Under `guide` the findings ride a
ready build as the report's `designSystem` notes; under `strict` they fail it, and the
report's next step names the rule either way. The board's canvas menu and the chat
column header's canvas menu offer the three rules (`designSystemRule.ts`); a frame
whose ready build carries findings shows a kit notes badge on its label, which opens
its source, and a build the strict rule failed says so on the frame. A lease's
first `canvas_read` carries the pinned kit's name, mode, token and primitive names and
guidance (`designSystemBrief.ts`, under 21 KiB), its catalog's entry names (1 KiB more)
and the canvas's rule; under Auto, before a project chat's first design, that guidance
also asks the agent to offer a kit from the project. `design_system_read` reads full kits,
and a kit's catalog entries by name with their JSX, kit and icon imports, notes and props (`kitCatalog.ts`)
so the agent writes a component the user names or tags as its entry gives it. A component
tagged from the composer's `@` menu (`componentPins.ts`) reaches the agent as a
`<canvas_components>` block naming the entry and its kit's ref; the sidecar strips that
block from the replayed bubble and keeps its names as chips. Once the build is ready, the write waits 1.5 s for
an open pane to start the preview and then one 13 s deadline for it to render. The pane reports
`loading`, `rendered` or `failed` through `canvas.reportPreview`; `CanvasPreviewReports`
keeps the latest per design, so a design that compiles and then throws reaches the
agent as `render_failed`. Reports are the pane's word, never canonical state. Read
and create return the same compact frames, and view the same build reports, without
element maps.
`CanvasWorkspace` owns board
mutations, including retry receipts and attachment bootstrap; the design-system
store owns immutable kit versions. Droid and Claude use
the per-chat loopback endpoint; Codex declares the same tools through dynamic
tools on thread start. A Codex summary's `canvasTools` records whether its thread
started with them: `v2` for the current toolkit, and `none` for a thread started
without it or with an earlier one (stored as `at_start`). A thread keeps its tools on
resume, so for `none` its pane and unwritten artifact cards offer a new chat on the
canvas instead.
Claude's session-local `PreToolUse` hook pins every
canvas tool-use ID to the lease live when the model made the call. Child
runtimes do not inherit the parent's Canvas endpoint without an assigned child
scope.

`canvas_view` reuses the preview capture below; the sidecar holds no
pixels. It needs the frame's current revision to have a ready build, then
`CanvasCaptures` broadcasts `canvas.captureRequest` naming that exact revision
and the image it wants (a PNG at 1x, 2x, 3x or the page's display scale, or a
vector design's root `<svg>`), and waits for `canvas.reportCapture` from the
pages watching the canvas when it asked. A page answers from its registered live
preview of that revision through `captureCanvasImage`, or refuses. The first
valid answer in the format asked for, a PNG at most 8 MiB or an SVG at most
256 KiB, returns to the model as image content beside the build facts; Codex receives it as an
`inputImage` data URL. No watching page, every watching page refusing or leaving,
or seven seconds without an answer return `capture_unavailable`. Revoking the
turn's lease aborts the wait, and a read revalidates its lease before delivery,
so a capture that settles after its turn ended is dropped. Writes and turn
settlement never wait on a capture.

`canvas_export` and `canvas_import_image` (`canvasImageTool.ts`) work in the chat's
project folder, which comes from the session, never from the agent. An export takes the same capture at
the scale or format asked for, sanitises an SVG with `sanitiseSvg`, and writes it
to a relative path inside the folder: no `..`, no absolute path, no symbolic link
on the way, and no replacing a file unless `overwrite` is set. An import checks the
named file the same way, then sends main a `canvas.importImage` request over the
sidecar's IPC channel (`desktopImageChannel.ts`); main reads and decodes it with the
importer it uses for a picked image and answers `canvas.importImageResult`, and the
agent gets a `canvas-asset:` reference. Main opens only the file the sidecar checked,
by its device, inode and size, and posts it only to the sidecar run that asked.
Ending the turn aborts both waits; an import that ends or times out is cancelled
with `canvas.importImageCancel`, and the image route refuses to save it.

### Canvas live previews

A Canvas design's preview is a `<webview>` guest in the board's DOM flow, and it
crosses all three processes. `electron/canvasPreview.cjs` owns the guest end:
the privileged `droidex-canvas-preview` scheme, the one guest document, its
restrictive CSP, the trusted intermediate and the registry of guests main
attached; `electron/canvasPreviewSession.cjs` shuts the guests' session off from
the network. `electron/canvasPreviewAssets.cjs` serves only signed canvas images
and content-addressed kit images and fonts through that same scheme.
`electron/mainWindow.cjs` enables `webviewTag` on the app window and installs
the attachment policy from `electron/webContentsPolicy.cjs` before loading it.
That policy routes the owned Canvas preview source through preview hardening:
any requested preload is deleted, Node, nested Node and nested guests are off,
and the sandboxed guest uses the isolated preview session. Other sources must
carry a one-time Browser reservation; `electron/browserGuests.cjs` validates
the reservation against the host, replaces the guest preferences and parameters,
and binds the guest to its Browser session. Browser guests do not use the
Canvas preview hardening or preview session.

The intermediate holds the compiled design in an opaque-origin
`sandbox="allow-scripts"` iframe, so generated `top.postMessage` reaches the
intermediate rather than the chat renderer and the three documents hold three
processes. Generated code gets no preload and no Electron API. The board drives
a preview through the webview element's `executeJavaScript` with nine audited
literals in `src/features/canvas/previewDocument.ts`: one hands over the
artifact and the instance identity, one drains a bounded queue of
`ready`/`resize`/`diagnostics`/`selection` events as one validated JSON
snapshot, one reads a vector design's root `<svg>`, and the rest carry the
board's element commands (pick, select, hover, probe, locate and a kit's draft
tokens) as JSON data to fixed calls.
`previewRuntime.ts` keeps exactly one poll in flight per guest on a bounded
cadence and revalidates the instance after every await, so a replaced preview
can never be reached by the guest it replaced.

Guests live in their own in-memory session, not the app's. CSP cannot bound
WebRTC — `connect-src` does not govern ICE and Chromium never shipped the
`webrtc` directive — so that session is where the network is closed: every TCP
connection resolves through a proxy at `127.0.0.1:1` with `<-loopback>` so
loopback is not bypassed, non-proxied UDP is refused, and every permission is
denied. The partition is forced at attachment rather than trusted from the
element, and `will-attach-webview` refuses any guest while that session is still
being configured, because an unconfigured session routes directly. Every path
that can create the app window waits on the same setup, so no guest can exist
before it.

Main owns termination, through three paths that each wait for no guest reply:
the renderer asks through a narrow `canvas-preview-terminate` IPC; main ends a
guest on its own `unresponsive` event; and main probes the generated frame with
a literal every two seconds, ending the guest when a probe misses a three-second
deadline. That last one is the only thing that sees a design which stops running
after it reported ready, since the intermediate stays responsive and the design
is a process of its own. The renderer, for its part, settles its own lifecycle
from the element's `render-process-gone`, `destroyed` and `crashed` events rather
than waiting out a poll deadline.

The artifact itself travels over the ordinary bridge: `canvas.readArtifact`
answers one revision's document, read from the derived build cache by
`sidecar/src/canvas/canvasBuildCache.ts`. A `CanvasChange` that creates, writes,
restores or rebuilds frames carries each named frame's build in `builds`; an
arrange, rename, hide or restack carries none, so the frames' element maps and
outlines are not sent again. A change naming a frame the renderer has never
seen without its build is answered by reading a fresh snapshot. Every build
state carries the registry's per-design `generation`, so a rebuild of
identical source — which is content-addressed to the same artifact ID — still
reads as a new attempt.

Canvas source selection is derived by `sidecar/src/canvas/sourceElements.ts` with the
TypeScript parser bundled into the owned compiler thread. That thread instruments native
JSX before handing derived files to esbuild; its existing deadline contains expensive parsing.
Canonical source is never rewritten by instrumentation; it remains the input to Tailwind.
Revision-scoped element IDs, UTF-16 source ranges and bounded diagnostics accompany a
successful compile into its cached ready outcome and frame. Designs above 8,192 native JSX
sites still render, with selection unavailable for that revision. Ready cache outcomes bind the
element map to the saved source with a digest. A changed map or source, or an element range
outside canonical source, forces a rebuild. Inline source maps preserve canonical locations
through bundling
without shipping host runtime paths or canonical source content in the final artifact map.
Direct edits reparse that source and
replace only literal ranges within the element's own site; computed/shared sites require an
agent edit and stale references require reselection. A className spelled with string literals,
including through a `cn()`/`clsx()` call whose arguments are all literals, is still a literal
site. `canvas.editElement` sets text, or a batch of whitelisted style properties in one
revision, or moves a layer of the outline: its JSX is cut whole and pasted among another
element's children within the same block of the same component, in the file's own indentation
and line endings, leaving strings and templates as written; a move into or out of text, or into
an element whose content a prop sets, is refused. It also removes a layer, closing a parent it
leaves empty to `<ul></ul>` and keeping an instance's component, or puts a copy right after it,
refused when the layer writes an `id`. The Components tab beside Layers adds a kit
catalog entry as a new frame rather than an edit: a `{ kind: 'component', entry, props }` seed
of `canvas.createFrames` names an entry of the kit the new frame pins, and staging writes the
frame's `main.tsx` as that entry alone, centred in a box that hugs it, with each prop picked in
the tab written on the entry's first element that uses a kit component (refused where the entry
writes that prop in code). The tab places the frame beside the selected frame, else the one
nearest the view's centre, records its creation as one step of the board's history that Undo
deletes, and once its preview draws, sizes it to the entry's box and a margin. The reply
names the row the edit lands on in the new revision (the moved layer, the copy, or the row
beside a removed one) so the selection and the keyboard can follow it; a replayed mutation answers `landed: null`. A style value is a pinned kit token's name, or a raw value that resolves to the kit
token with that value and stays raw only when the kit has none. What a style edit writes is
what a person writing Tailwind would: the class that says the value in place of the classes it
makes dead, with the style attribute only where no stock class says it or a frame-scoped class
or inline shorthand would win. The edit commits through the workspace's revision
compare-and-swap; its ledger record answers a retry with the original receipt. Image edits
remain unavailable until the asset store can verify ownership.

The source drawer keeps drafts and save operations in the feature-local
`canvasSourceStore`, outside panel mounts. Switching utility tabs or hiding the
pane retains them. Deliberate Close discards the entire canvas source lifetime;
a late save callback can settle only its captured lifetime and operation.

A transport failure keeps the exact write and mutation ID for **Try that save
again**, even after typing, a frame switch or a head update. A server refusal
uses the client's typed error contract and releases that request for a new
save. New typing remains unsaved after replay. A historical receipt proves its
write committed; it never replaces a newer head already read by the drawer.
Compare exposes the competing source as read-only text in a focusable scroller.

For image imports, preload passes a native dropped `File` path or main opens its
own picker. Main checks the 10 MiB limit and matching extension, decodes PNG/JPEG
with `nativeImage` and WebP with `@napi-rs/canvas`, then checks the 8192-pixel
dimension limit. Its private loopback route sends the
selected path with a digest and decoded dimensions to the sidecar; the sidecar
rejects a changed file and stores accepted bytes by hash under the canvas. An
SVG is not decoded in main: the sidecar rebuilds it from an allowlist
(`canvasSvg.ts`), keeping vectors and dropping script, outside references and
entity declarations, and stores only the rebuilt markup. Main serves an SVG
asset only when it starts with that rebuilt prefix, under an inert CSP. Each
asset has a durable metadata record, and `canvas.listAssets` recovers its ID
even when the import reply or original file is lost.
`canvas-asset:<assetId>` in source becomes a signed, canvas-scoped preview URL
when an artifact is read. Main binds each preview's generated frame to its
canvas and refuses asset requests from another canvas, an unbound guest or the
default session. Kit WOFF2 data is stored once under the profile and referenced
from generated CSS through the same preview scheme.

A Figma frame link pasted on the board is read by main, which alone holds the
Figma personal access token: the newest `figma` secret in the agent secrets
vault (`agentSecrets.cjs` `valueFor`). With none saved, the import card opens
the vault's own paste card through `secrets-ask-figma`, a request main opens
for itself; saving it replaces a refused `FIGMA_TOKEN`, and the token then
shows in Settings › Passwords & keys like any other. A link pasted while a token is
saved imports with no card. `figmaImport.cjs` reads the node through Figma's REST API, asks
Figma to render vector layers and vector-only frames (icons) as SVGs, downloads
image fills, imports both through the image importer above, and reduces the rest
to the protocol's `FigmaBox`. It also fetches the faces the frame's text is set
in from Google Fonts as WOFF2 (`googleFonts.cjs`: the Latin subset and any other
the text needs, picked locally from the ranges Google lists so the design's text
is never sent, within a budget that fits the design's source limits); a family
it cannot embed is named back, and a toast names the ones this
computer lacks too. The renderer creates the frame with a `figma` seed;
the sidecar validates it (`figma.ts` in the protocol's wire schemas, which caps layer count, depth and
text length, and limits colours, font names and font data to characters a
Tailwind class or stylesheet can carry) and draws it as `main.tsx` with
Tailwind classes (`figmaJsx.ts`) beside a `fonts/<family>.css` stylesheet per
family. The drawing is fluid, because a frame is a viewport the user resizes:
the root fills the frame, auto layout becomes flex, a fixed width that holds
text becomes a basis that shrinks in proportion, a fixed height that holds text
a minimum, other frames place children by their Figma constraints, a clip stays
only where a child paints past its box or into a rounded corner, and strokes
become spread shadows so they never move content.

### Electron main gauges

- `electron/performanceMetrics.cjs` collects live WebContents, live PTYs, and
  process memory/CPU; the renderer reads it through
  `window.droidex.getPerformanceMetrics()`.

### Replay harness

`npm run perf:replay -- --scenario <name>` boots the real sidecar pipeline
(SessionManager, SessionEventFlow, SessionTimeline, SQLite history, bridge
WebSocket) against a scripted provider and writes JSON + Markdown artifacts
to `reports/perf/`. Headless scenarios: `smoke`, `idle`, `streaming`,
`multi-agent`, `agents-4`, `agents-16`, `agents-27`, `long-history`,
`long-tail`, `session-switch`, `soak`. The browser pane, hidden-window CPU,
and sidecar-restart are documented skips (restart belongs to the supervision
phase). The design canvas has its own headless scenario, `npm run perf:canvas`:
Playwright streams board gestures at 120 Hz into the board harness and counts
React commits and layout reads per frame and long tasks per gesture.

A/B probes (`npm run perf:compare` / `npm run perf:report`) measure the same
self-contained metrics on a baseline git worktree and on this tree. Metrics
that need phase-0/1/4 code are labelled **candidate-only** and never get a
fabricated baseline. `npm run perf:gates` / `npm run quality:perf-gates` fail
on bounded mounted rows, bounded queues, marker loss, soak leaks, terminal
delivery amplification, feed rebuild counts, and the canvas's commits and
layout reads per pan frame and long tasks during gestures. Timing CPU/RSS is
recorded and warned, not failed, on shared runners. Bundle bytes stay gated by
`npm run quality:bundle-budgets`. Release numbers live in
`docs/performance-budgets.md`.

## Remote and local profile

Electron owns the opt-in remote host, OS-keychain-encrypted identity/TOTP/device
state and keep-awake lease. Its separate `sidecar/dist/remoteHost.mjs` bundle
connects outbound to the hibernating Cloudflare relay and to the existing local
bridge. The relay stores public name ownership and forwards bounded opaque
frames; pinned, signed P-256 handshakes derive separate AES-GCM direction keys.
Only the laptop verifies authenticator codes and admits devices.

A paired browser runs the same renderer as the Electron window; only its
transport differs. The Remote web client (`remote-web/`) pairs the browser,
then installs `window.droidex` from `remoteDesktopApi.ts` before it imports
`src/App`. Inside the encrypted channel, `packages/remote/src/tunnel.ts` chunks
and compresses messages, and each authorized browser gets a `PeerSession` in
the Remote host that owns three things: bridge sockets it opens to the local
sidecar exactly as the window does, terminal ports, and desktop API calls.
Desktop calls reach Electron's own handlers through `electron/remoteDesktop.cjs`,
which binds `electron/desktopApi.cjs` (the method table the preload also
exposes) to a per-browser sender. `REMOTE_DESKTOP_METHODS` in
`packages/remote/src/application.ts` lists what a browser may call; methods that
drive the laptop's own window (native dialogs and browser panes, updates,
relaunch, Remote pairing) are left out. A trusted browser can therefore do
what the window can: start and steer agents at any autonomy, answer permission
requests, run terminals and use Git.

The browser starts from the window's stored projects, theme and agent settings
(`renderer-storage-read`), so the laptop window must be open. Projects and chat
organization stay one list: each copy saves locally and relays the value
through `shared-storage-write`, which Electron forwards to the window and every
other browser (`useSharedStorage`). A browser re-reads these keys whenever it
reconnects and drops a save made from its stale copy. Browser identities are non-extractable keys
in IndexedDB. Generic Web Push is sent directly by the laptop using locally
generated VAPID keys. There is no cloud agent job, offline message store or
provider credential in the client.

The sidecar's dedicated usage worker incrementally ingests Claude Code, Codex
and Copilot CLI JSONL, Grok Build's per-session usage files, the turns DROIDEX logs
for Antigravity, Factory Droid's mutable settings metadata, and OpenCode's read-only
SQLite usage rows into the profile-scoped `usage.sqlite` ledger.
Normalized events and their cursors commit together; harness-specific dedupe
keys make replay and rotation idempotent. Each adapter has an independent
indexing state, so a failed source cannot poison the database or stop other
sources. Snapshots remain responsive while indexing and are explicitly labeled;
the renderer does not publish partial totals as a finished profile. Token
categories remain nullable, daily activity and session/model sets are
rebuildable caches, and the renderer reads only bounded aggregates through an
authenticated localhost endpoint. This work stays off both the renderer and
Remote host event loops.

#### How usage counting works

The usage worker starts with the sidecar, independently of opening Profile.
Claude/Codex/Copilot JSONL, Grok usage files, Droid settings and OpenCode database/WAL changes wake
incremental ingest; each source also reconciles every minute. Persisted cursors
and request identities make scans, file rotation and restarts idempotent.
Claude uses message ID plus request ID and retains the largest streamed usage
snapshot. Codex uses per-request usage or consecutive cumulative differences,
matches response records to their notifications, and skips the dense inherited
history burst at the start of a fork while retaining its counter baseline.
Droid settings supply cumulative session counters, so their deltas are stored;
they cannot supply a reliable request count. OpenCode uses message identities.

Schema v4 stores counts and identifiers in `usage_event`, including provider,
model, session, workspace, timestamp, cache subsets, reported/estimated cost and
the applied price version. Only a richer Claude snapshot may update an existing
request; identities remain immutable. `usage_session` stores observed first/last
usage timestamps and request counts (unknown for Droid), and
`usage_session_model` records its models. `usage_daily` is a rebuildable aggregate
cache. Unsupported schemas fail with backup/remove/restart recovery instructions;
there is no automatic migration or deletion of a user's ledger.

Estimates use versioned, dated official Anthropic/OpenAI list prices, including
cache reads, 5-minute/1-hour Claude writes, supported service tiers and context
thresholds. An aggregate Claude cache write without a TTL breakdown uses the
default 5-minute rate. Unknown/custom model IDs stay unpriced rather than being
matched to a similar model. Reported cost takes precedence over an estimate in
the usage breakdown. Missing core token counters and unpriced requests have
explicit coverage flags; optional, omitted cache fields do not make a known
token total uncertain. Days use the machine's IANA timezone, which is included
in every snapshot. Prompt text and raw log contents are never stored. Nothing
leaves the machine except the already-published public profile aggregates;
the authenticated laptop/Remote snapshot also contains only aggregates. Future
opt-in aggregation can reuse these summaries without paths or session IDs.

Snapshots expose one set of top-level `harnesses` and `models` breakdowns with
session/request counts, token and cost sums, and independent completeness flags.
`mostUsedHarness` identifies the first harness, ordered by sessions then tokens.
Top-level `days` uses the same `tokensComplete`, `costMicrousd`, and `costComplete`
fields. The strict transport allowlist bounds rows to 32 harnesses, 256 models,
and 366 days; the authenticated response also has a 256 KiB byte limit.
Public profiles select only day/date token counts and `tokensComplete`, plus the
top five harness/model names and session counts. Identifiers, costs, paths, and
session IDs are excluded from that published subset.

The same ledger has an append-only, ID-only `droidex_session` table for the
profile headline session count. The sidecar seeds durable top-level
`app_sessions` from canonical history at startup and records every successful
create or resume idempotently. Profile reads wait for that worker write tail.
Child sessions and session metadata never enter the table; harness and model
rankings continue to count only usage-bearing provider sessions.

Opt-in public profiles use the stable `/public/<username>` route. The laptop
signs a strictly allowlisted aggregate with its P-256 username-owner key and
explicitly publishes the bounded payload and signature to the handle's Durable
Object. The viewer fetches that public bundle, verifies the owner signature, and
never contacts the laptop. Update and exact-current revoke remain owner-signed;
private usage events and Remote credentials stay local. The short route trusts
the relay's username-to-key registry for public-profile authenticity; paired
Remote sessions independently pin the laptop key. See [Local usage ledger](usage.md)
and [Remote and Profile](remote.md).

## Build path

`npm run build` runs frontend typecheck and Vite build, builds the sidecar bundles, and syntax-checks Electron CommonJS entrypoints. The sidecar build emits `sidecar/dist/sidecar.mjs` plus the `historyPersistenceWorker.mjs`, `compilerWorker.mjs` and `usageWorker.mjs` entries and the Remote host bundle beside it; Electron uses the main sidecar unless `SIDECAR_ENTRY` is set and packages the bundles from `sidecar/dist`.

Packaging adds one more resource beside that bundle. The design compiler loads esbuild, Tailwind with `tailwindcss-animate`, PostCSS, React, Lucide, Recharts, Simple Icons and shadcn/ui's peers (`radix-ui` and its `@radix-ui/react-*` primitives, `@radix-ui/react-icons`, `class-variance-authority`, `clsx`, `tailwind-merge`) at run time, and a packaged app may not resolve them from a checkout or download them, so `npm run canvas:runtime` stages one complete runtime per architecture under `sidecar/canvas-runtime/<arch>` and `extraResources` copies the matching one to `resources/sidecar/canvas-runtime`. `sidecar/src/canvas/designPackages.ts` maps each bare specifier the design allowlist exposes to its ESM entry, which the compiler resolves through the same runtime anchor so unused icons, chart exports, brand marks and primitives can be removed. Most of those packages export that entry to `import` only, so an entry naming a file is read at its path inside the package `require` finds. Radix's primitives are listed by name rather than matched by prefix, so its internal packages stay out of the allowlist; the umbrella re-exports every listed primitive, which is how staging reaches their files. `electron/appPaths.cjs` derives that directory from the app resources; the supervisor in `electron/sidecar.cjs` sets `DROIDEX_CANVAS_RUNTIME_DIR` in the child environment; `sidecar/src/canvas/canvasRuntime.ts` is the only reader, anchoring the compiler's `require` there and naming the owned `ESBUILD_BINARY_PATH` the compiler thread receives. Without that variable a checkout resolves from `sidecar/node_modules` exactly as it does in development, unless a staged runtime's manifest is sitting beside the compiler, which means a packaged app lost the variable and compiles nothing. A relative value is a malformed host and is refused outright.

Canvas source export is a host action. Electron main opens the destination chooser, then calls a schema-validated sidecar HTTP route with a per-process `CANVAS_EXPORT_TOKEN` that never reaches the renderer or agent children. `canvasExport.ts` reads one immutable revision and its pinned kit, copies only the canvas and kit images its source and kit refer to, and refuses collisions and linked destination paths. The ordinary Canvas WebSocket exposes no destination path or export command. The exported project includes source, kit files and fonts, pinned build dependencies, and a local build/preview script; a library package is pinned only when the source or kit imports it, which the compiler thread reads with the TypeScript parser, as the sidecar's main thread never loads it. Design-system export, from the more menu of a kit's document, takes the same path on its own route: `designSystemExport.ts` writes one kit version's files under `src/`, its examples, its guidance as `DESIGN.md`, its light and dark tokens as `modes.css` and the kit images it shows or refers to under `assets/`, with each file's `kit-asset:` references rewritten to relative paths to those copies, through the same empty-folder writer. New app, beside it in that menu, takes the same path on `/canvas/design-system-app` (`designSystemApp.ts`): from one kit version in the mode the document shows, it writes the tree a canvas export writes, with a starter `src/main.tsx` named after the chosen folder in place of a design, the kit's guidance as `DESIGN.md` and an `AGENTS.md` that names the kit's primitives and catalog entries for coding agents. Main answers a chooser export with the folder it chose, so the renderer offers a chat there. Every export that copies a kit into `design-system/` also writes `design-system.json`, naming the kit's id, version, name and selected mode. A chat created or resumed in a folder whose root holds a valid one naming a kit other than Auto (`designSystemManifest.ts`, read once by `SessionLifecycle`) gets a short addition to its harness's system prompt (`sessionGuidance.ts`): build from that kit version, read `AGENTS.md` and `DESIGN.md` (or a canvas export's `canvas-export/guidance.md`) first, take every value from its tokens, and run `design_system_check` after changing UI. Design chats keep their own brief, and Devin, which DROIDEX gives no system prompt, relies on `AGENTS.md`.

Export to project, from a frame's More menu in a chat that has a project folder, skips the chooser. The renderer names the chat and a folder relative to its project, with a request ID; the sidecar takes the project folder from that chat's session, never from the renderer or the request. It reads the revision first, then makes the folder under the project's real path. Before each staged write and before publication it finds the folder, its staging copy and their parent again, and refuses with nothing published once one has moved, become a link or left the project. A window remains between each check and the write after it, because Node has no directory-relative rename. `ProjectExports` admits the export against the chat, so closing the chat aborts it with `scope_expired`. Closing the dialog cancels it through main by its request ID, which aborts the HTTP request. Either way the staging copy is removed and the folder stays empty, though folders made for it stay. A late answer to a closed dialog shows nothing. A frame whose kit was made from that project's shadcn/ui library is exported as project source instead (`projectLibraryExport.ts`): when components.json, its ui alias and stylesheet still read and every module the kit recorded is still a file in the ui folder that the alias reaches through `tsconfig.json`'s paths, and copying it again gives the kit's file (so a project with the same paths but other components does not pass), each `@droidex/design-system` import becomes imports of those modules through the alias, each kit token the project sets as the same kind of value in both modes becomes the project's, under the stylesheet's own spelling (`hsl(var(--x))` where the project sets bare HSL channels), and the export writes only that source, the images it refers to, the kit's guidance, a `tokens.css` holding the kit values of tokens the project lacks, and a README naming each mapping. Otherwise it copies the kit as any export does, and the README says why. The compiler thread reads the imports, so the sidecar's main thread parses no TypeScript. A plain export always copies.

A kit's other actions are Canvas WebSocket commands answered by `designSystemCommands.ts` without a canvas or scope, because kits are global. The document lists, reads and saves versions, restores an earlier one, and from its more menu duplicates the kit as a copy with `copiedFrom` provenance or deletes it with Undo; the design system picker's new-kit form imports a pasted DESIGN.md, CSS variables or a Tailwind config. An agent's `design_system_save` change to an existing user kit is not saved: `designSystemProposals.ts` keeps it as the kit's one pending proposal, which the user reviews in the document and accepts as the next version or discards. Every save goes through `saveDesignSystem`, the owner `design_system_save` saves through, and a new kit is named by its mutation ID so a retried save finds the version it published. `designSystemImport.ts` maps familiar token names onto the `--ds-*` contract the shared primitives read and keeps every other token under its own name; a read reports those as `unmapped`. `designSystemTokens.ts` owns the root and `data-mode` token rule, hex expansion and the competing-value report for import; the importer's wider selectors build on it and refuse competing values. Imports parse CSS with PostCSS and read a config's literals only (`configLiterals.ts`), never running it, and keep the TypeScript parser out of the sidecar's main thread. Pasted nesting, token count and value nesting are bounded before any recursive reader runs, so an oversized paste is refused as `invalid_input`. The renderer reaches these commands through `canvasClient.designSystems`, and the export answers its IPC call with a result rather than a throw. A shadcn/ui library imports from its `components.json` alone (`designSystemLibrary.ts`), which needs the `tsconfig.json` beside it to map its aliases and the stylesheet and Tailwind config it names: DROIDEX copies up to 96 of the ui folder's components, those the canvas can load, and the cn() helper into the kit (which holds up to 128 files, twice a design's) with their `@/` imports pointed at the kit's files (`libraryComponents.ts`), records in the kit's provenance one review record per file it left out, or kept while the kit entry takes none or not all of its exports, each with a reason code and a detail of at most 200 characters that never names an absolute path; up to 128 records within 32 KiB are listed, with a count of each kind, so a long record never refuses the import, and the document shows them under its provenance line, imports the stylesheet's custom properties through `designSystemImport.ts`, and keeps the Tailwind config's literal theme as the kit's `tailwind.theme.json` (`libraryTheme.ts`), reporting and leaving out the values that are computed or that the kit's theme cannot hold. The compiler thread reads the components' imports and exports with the TypeScript parser (`moduleDeclarations.ts`), so this path keeps it out of the main thread too. The canvas applies that file as `theme.extend`, so a key it names replaces the stock value, while a hand-made kit's tokens only add classes (`kitTailwindTheme.ts`); style edits and adherence read the same theme. A Tailwind 4 project, a `tailwind.prefix` and `cssVariables: false` are refused, since the canvas builds unprefixed Tailwind 3.4 classes over the stylesheet's variables.

A kit's `catalog.json` (`kitCatalog.ts`) lists insertable JSX for its primitives: up to 128 entries, each a name, the kit file it shows, the kit exports and lucide-react icons it names, one JSX element or fragment of at most 4 KiB and a note. It is data and never runs on its own. After the kit's entry and examples, `KitPreviews.check` asks the compiler thread to check the catalog (`catalogCheck.ts`): each entry is parsed on its own and must be exactly one element or fragment naming only its own uses and icons, what it binds itself and `undefined`, so no entry can borrow another's import, reach a global or load a module; then every entry is built once under the kit, each as its own module with its own imports, so the kit's real exports decide what an entry may use and a failure is told as the entry whose module it is in. A broken entry refuses a save as a broken example does. The presets carry hand-written catalogs (`presets/catalogs.ts`). A shadcn/ui library import seeds the catalog from shadcn's own demos at a pinned commit (`libraryCatalogSeeds.json`, written by `tools/extract-shadcn-catalog.mjs`), keeping a seed only when its module was copied and the names it uses are kit exports, leaving out one that gives a component's literal `cva()` variant (such as `variant` or `size`) a quoted value the table does not define (esbuild does not type-check, so the build cannot catch it) with a `demo_left_out` record in the import review, and leaving out one that fails the save's catalog check with a save diagnostic (`libraryCatalog.ts`). The seeded kit carries shadcn/ui's MIT notice as its file `licenses/shadcn-ui.txt`, so an exported kit keeps it. A seeded entry's optional `props` (at most 8, each a name, 2 to 32 options and a default among them) are the enum variants of its first element that uses a kit component, read from the one `cva()` table that component's own declaration uses, in the file the kit entry exports it from, only when `cva` is imported as a value and every key and value is a literal (`libraryVariants.ts`); a component that uses no such table, or two, offers none, and boolean variants are left out, and the default is what the demo writes, else the table's default. The document view carries each entry's name, module (null when the entry names no kit file), note and props, and the JSX stays in the sidecar. The document lists them after the Components section's notes and previews, in a Components section of its own for a kit without one, and its search matches an entry's name, module or note (`CatalogSection.tsx`, `documentSearch.ts`). An open entry runs in one live guest: `canvas.readKitPreview` with a `{ kind: 'catalog', ref, entry, props }` target builds that entry alone on a page from the saved version its `ref` names (a proposal's catalog is never built), with the variant picks in `props` written on it, keyed apart from the previews by entry and picks, so the preview cap is untouched. An entry at its defaults can be kept as its capture, an `{ entry }` item stored beside the previews' stills under a hash of the entry's name, and the canvas drawer's Components rows show it as their thumbnail; a picked variant is built live and never captured.

Anchoring `require` is not a boundary on its own: node resolution also walks ancestor `node_modules`, `NODE_PATH` and the user's global folders, and a transitive `require` inside a package cannot be intercepted. The boundary is that the tree is exactly what staging produced. Staging writes `canvas-runtime/manifest.json` listing every file it placed with its size, and the compiler thread walks the runtime under a root canonicalised once: every entry has to be a regular file the manifest lists at the staged size, or a directory the manifest has files under, and anything else — a symbolic link, an unlisted file, an unlisted directory — refuses the runtime. Comparing the tree to the manifest rather than the manifest to the tree is what catches an entry nobody staged, such as a nested `node_modules` link that changes resolution without touching a listed file. Only then is anything loaded, through the one `require` built from that same canonical root, which is also the resolver a design's imports go through; the thread's environment drops `NODE_PATH` and `NODE_OPTIONS`. A runtime that fails answers every request with one curated unavailable sentence and loads nothing at all, including on the shutdown path. `npm run canvas:probe` compiles the design kit's own example through that contract with the network refused, then requires damaged copies and misnamed roots to compile nothing and to resolve no module outside the runtime for the whole of a graceful shutdown, and checks that `npm run release:verify:mac`'s own copy of the rule refuses every tree the compiler refuses, for each fixture it exercises. That gate also `require`s esbuild, Tailwind and PostCSS in a child process, because a tree can agree with its own manifest and still be short of a dependency one of them needs; `npm run canvas:runtime` runs the same gate, so an incomplete staging input fails where it was made. It proves those pinned packages load through CommonJS from the owned root, with nothing resolved outside it by that loader; it is not a sandbox, and the manifest sizes remain the only account of what the files contain. The one entry staging never places that the runtime tolerates is a regular `.DS_Store`: Finder writes it into any folder a user opens, and the app's signature omits it, so refusing it would disable Canvas over a still-valid app.

## Update path

Free macOS builds (self-signed when configured, otherwise ad-hoc) use Sparkle against architecture-specific,
EdDSA-signed appcasts and ZIPs attached to this repository's GitHub releases.
Installs up to 1.8.3 read the same feed from the `droidex-anas/droidex-releases`
mirror. With automatic updates on
(the default), DROIDEX checks for a new version and downloads it in the
background, at most three times for one release; with them off, it does both only
when the user asks. Either way it installs when they restart into it or next
quit. The future Developer ID path uses `electron-updater` and
`latest-mac.yml`. The source archives GitHub adds to a release are never an update.

`electron/appUpdater.cjs` owns the update from a found release to the restart
and sends each state to the renderer, which shows it above the profile in the
sidebar and in Settings. Sparkle opens no windows of its own: the native addon
(`native/sparkle-updater`) is its user driver, reports download progress to
Electron and holds the unpacked update until the user restarts. The restart asks
first while agents work, then has Sparkle quit the app. That is the ordinary quit
(`electron/appQuit.cjs`) without its question: it saves open documents and stops
the sidecar, and Sparkle then replaces the app and opens the new version. Quitting with an
update waiting installs it without reopening the app.

`src/features/release-notes/` shows what each version changed, opened from the
Help menu or that sidebar line, which stays once after an update until it is read
or dismissed. The page is laid out from `docs/releases/v*.md`, which the app
ships, so a release needs nothing besides its notes. Those of a version still on
its way are read from its tag on GitHub.
