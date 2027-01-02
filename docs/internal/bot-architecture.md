# DROIDEX Bot: architecture blueprint and implementation plan

Status: design, not yet built. Revision 3, written against `origin/main` at
`48a95606d` (Release DROIDEX v1.7.17). Revision 3 answers the re-review of
Revision 2 (Library: "DROIDEX Bot Revision 2 re-review and schedule
verdict"); section 9 maps each finding to the change it caused and the code
that was checked. The product specification is the Library document "DROIDEX
beta: one autonomous bot" (`plan.md`); this file keeps its direction, records
where the code says otherwise, and cuts what the beta does not need.

New files are written as plain text, for example sidecar/src/bot/BotService.ts
(new), because the docs check only resolves paths in inline code to files that
exist.

## 1. The specification in one page

The user talks only to one persistent Bot in one durable conversation, Home.
Bot turns each outcome the user asks for into a commitment with its own
completion criteria, delegates the work to child chats on the harnesses the
user enabled, answers the children's technical questions itself, brings only
real decisions and gated actions to the user, follows pull requests and CI,
checks evidence itself, and reports one verified result per outcome. The user
never has to open a child.

| Area | What the specification asks for |
| --- | --- |
| Identity | Opaque `botId` made once. Default name **Bot**. Name and personality are user-set, independently resettable, never inferred from model, child or repository text. |
| Runtime | One sidecar owner, `BotService`, with a versioned store: profile, Home (segments, harness, model, effort, generation, pause), delegation policy, commitments, children, PRs, runs, continuity checkpoint. Transcripts, Library and PR watches keep their owners. |
| Lifetime | Work continues with Home closed while the sidecar runs; missed timers and wakes recover on launch. A sleeping machine runs nothing. |
| Access | Home and children default to maximum autonomy that still enforces gates; stricter user policy always wins and is restored on resume. |
| Home harness | One active Home harness, chosen only by the user in Customize. Same harness: in-place model and effort change. Other harness or account: checkpoint handoff from durable state, never from a model summary, and never a call to an exhausted model. No automatic Home switch, no child migration. |
| Delegation | Children are routed per assignment across enabled harnesses by capability, suitability, quota, reset time and continuity. Explicit user choices win. A child's harness and account are fixed at launch. |
| Tools | `chat_*` for delegated threads, `item_*` for commitments and evidence, `route`, PR tools, watches, artifacts, `ask_user`. Typed inputs, stable references, never a title as a target. |
| Questions | Children's questions go to Bot first. Bot's answer is a normal user-role turn labelled "answered by the bot" and never counts as consent. |
| Gates | A merge or push into a default branch: only an authenticated user decision tied to request IDs. Classified by effect, enforced before the effect, bundled in one Home message. Everything else is Bot's to decide (4.3). |
| Hooks and wakes | Reuse sidecar lifecycle hooks. Node compares PR, CI, source and timer revisions; models are woken only for actionable change. No fixed caps on wakes, turns, children, PRs or retries; a user quota line replaces them. |
| Budget | Stop starting new work at a user-set share of each quota window across Home and children. Pause new dispatch once, notify once, keep recording, recheck at reset. |
| Commitments | Waiting, ready, running, verified complete, needs user, paused, failed, cancelled. Completion only through `item_finish` with evidence the sidecar can retrieve. |
| Recovery | Persist intent before effects; key by commitment, trigger revision and intended output; inspect before retrying; pause on ambiguity. |
| Activity | One row per user-visible commitment, sorted by last meaningful change; `bot.activity.list` / `bot.activity.read`; `bot.activityChanged` over the ordered stream. |
| Files | Outputs Bot made for the user, as Library and workspace references with version and originating commitment. |
| Customize | Character (name, appearance reference, personality), Instructions (user-authored, length-limited, revisioned), Memory (4.13), Harness & Model with independent Reasoning (Home only), capabilities read from their owners. `bot.home.updateSettings` with expected generation and revision. |
| Release test | "Fix the auth test, review PR 904, draft release notes": three parallel children, bot-answered questions, one bundled approval surviving restart, CI failure and review handled in the responsible child, one final message, nothing merged or published. |

Prompts: a stable Home role prompt and a scoped child prompt, assembled in
four layers (role and tools; user-controlled profile and instructions with
revisions; factual continuity; the current input, with user messages kept
apart from typed background events). Revisions delivered per live runtime;
renames replace, never append.

### 1.1 Where the beta deliberately differs from the specification

These are product scope choices. Each is the smaller safe default.

| Specification | Beta | Why |
| --- | --- | --- |
| Home and children at maximum autonomy | Home works in a folder of its own at `high` (4.3). Review, investigate and write children change no files and run no commands that do. All but Devin's readers can use the browser, and apps the user allows (4.3). An `implement` child writes code on any harness, at the autonomy Bot picks for it, `high` when it names none (4.3) | The user sees what a child may do and can hold it lower. A merge into a default branch waits for the user at every level. |
| Budget | A quota stop line (4.10); daily spend caps and reservations deferred | A reading is an aggregate per account; no harness reports per-turn cost in advance. |
| Rename from Home or Customize | Customize only; in Home, Bot points to Customize | Settings change only through authenticated bridge commands (4.4). |
| Taking over a chat the user started | Deferred; a child starts from its branch or pull request with `from` | A chat's owner decides who may message, stop and answer for it, and that must never change under the user. |
| `verify_run` and local check evidence | Sidecar-read facts only: CI at head, PR state, artifact version, user answer (4.8) | No contained runner; a child's reported exit code is a claim. |

## 2. Git state

```text
branch        thread/project-52df726f-t1-w1 (revision 1 e2a70b9b9, revision 2 29009edd1)
origin/main   48a95606d0b93987622158433db2c7cd1d368802  (fetched 2026-12-21)
```

No Bot code exists yet; `SessionPurpose` is still
`'chat' | 'design' | 'mission-control'`.

## 3. What exists, and what Bot does with it

Verdict key: **reuse** as is, **extend** with a small owned change, **pattern**
means copy the design but not the class, **not used** means Bot keeps its own
owner for that job.

### Projects

| Symbol | File | Verdict |
| --- | --- | --- |
| `ProjectSessions.create`, `ChatLaunch` | `sidecar/src/projects/sessions.ts` | **Extend.** Bot children launch through it with an explicit `appSessionId` and the Bot role, recorded on the summary before the first turn. |
| `classifyApproval`, `worktreeGateContext`, `requestsSandboxAccess` | `sidecar/src/projects/gateApproval.ts` | **Reuse as is** for classification only. Classification is not containment (4.3). |
| `classifyGatePrompt`, `GateKind` | `sidecar/src/projects/gateNet.ts` | **Reuse.** |
| `ProjectCommandGrant`, `consumeCommandGrant` | `sidecar/src/projects/types.ts`, `sidecar/src/projects/ProjectService.ts` | **Pattern** for Bot's one-shot grants, with the eligibility rules in 4.4. |
| `rankHarnesses`, `classifyModelCost` | `sidecar/src/projects/routing.ts` | **Not used for ranking**; see 4.9. |
| `createThreadWorkspace`, `removeThreadWorkspace` | `sidecar/src/projects/threadWorkspace.ts` | **Extend.** Today it picks the branch and path during creation (`freeBranch`, `freeWorktreePath`, lines 38 to 63). Bot allocates both in its launch intent first, so creation takes an exact branch and path and fails if either is taken by anything else. |
| port ranges | `sidecar/src/projects/portRanges.ts` | **Reuse.** |
| harness failure parsing | `sidecar/src/projects/harnessFailures.ts` | **Reuse** the parsing (limit, sign-out, reset time). Bot never moves a child. |
| `ProjectWakeQueue` | `sidecar/src/projects/ProjectWakeQueue.ts` | **Pattern** for claim, deliver, settle. Not its receipt rule: it settles `unknown` as consumed; Bot reconciles by delivery id (4.6). |
| `setLead`, `stopReplacedLead`, `leadGeneration` | `sidecar/src/projects/ProjectRuntime.ts` | **Pattern** for Home replacement. |
| `report`, `ask`, `request_gate` | `sidecar/src/projects/workerTools.ts` | **Pattern** for the child manifest. |
| `projectToolSet`, `projectToolRole` | `sidecar/src/projects/projectSessionTools.ts` | **Pattern.** A tool set recorded on the summary and checked on resume. |
| `ProjectRole` (`lead`, `rescue`) | `sidecar/src/projects/projectMcpPolicy.ts` | **Extend.** The provider launch seam already has two contained scopes keyed by it: `lead` has no built-in tools, `rescue` is read-only. Bot's read-only roles share the `rescue` scope (4.3). |
| request replay map | `sidecar/src/projects/bridge.ts` | **Pattern for bridge commands only.** Process-local; Bot's effect ledger (4.6) dedupes effects. |
| `ProjectService`, `ProjectRuntime` as classes | `sidecar/src/projects/` | **Not reused.** Bot is not a Project. |

### Sessions

| Symbol | File | Verdict |
| --- | --- | --- |
| `SessionManager.whenSessionsKnown` | `sidecar/src/SessionManager.ts` | **Reuse** as the boot gate before reconciling Bot state. |
| `isProjectSession` | `sidecar/src/SessionManager.ts` | **Extend** into `isOwnedSession` (Project, Bot, or an id Bot has reserved in a launch intent). |
| generic commands `approval.respond`, `question.respond`, `session.send`, `session.updateSettings`, `chats.organize` | `sidecar/src/SessionManager.ts` (command table, lines 1601 to 1795) | **Extend.** They target any `appSessionId`; for a Bot-owned session they are refused and the reply names the `bot.*` command to use (4.2). |
| `SessionToolServers.start` | `sidecar/src/SessionToolServers.ts` | **Extend.** A session with `botTools` gets the Bot server for its role, the browser and computer use. Home also gets the user's chats, secrets, Library and automations (4.7). |
| `SessionLifecycle` create, resume, send, steer, withdraw, interrupt, close | `sidecar/src/SessionLifecycle.ts` | **Extend.** Resume consults Bot the way it consults Projects (`mayContinue`, `SessionManager.ts` line 1239): a non-active Home segment or a stopped child does not resume. |
| `deliverScheduledMessage`, `dispatchTurn` | `sidecar/src/sessionAutomationDelivery.ts` | **Extend** with a delivery id written on the delivered user row (4.6). Today it takes prompt text only (line 22). |
| transcript user row `steerId` | `packages/protocol/src/transcript.ts`, `sidecar/src/SessionTimeline.ts` | **Pattern.** A row already links to its pending steer by id; a Bot delivery links the same way with `deliveryId`, and a bot answer carries typed `answeredBy`. |
| `session.updateSettings`, `SessionModelSettings` | `sidecar/src/SessionModelSettings.ts` | **Reuse** for in-place changes with field-level acknowledgements. |
| `SessionInteractions` | `sidecar/src/SessionInteractions.ts` | **Extend.** Gate review, Stop cancellation, grant consumption and once-only allows apply to Project workers only (`projectToolRole(...) === 'worker'` at lines 199, 318, 386, 568). They move to one `isGatedAgent` predicate covering Project workers, Bot Home and Bot children. |
| `claudeOptions` | `sidecar/src/providers/claude/claudeOptions.ts` | **Extend.** It loads user, project and local settings (line 62) and restricts tools and MCP servers only for Project `lead` and `rescue` (lines 66 to 72). Every Bot role gets `strictMcpConfig` and an explicit tool list. |
| `claudeAutoFixHook` | `sidecar/src/providers/claude/claudePermissions.ts` | **Reuse** to ask on gated classifications. It is a classifier over tool input, not a boundary. |
| `codexAutonomy`, `RESCUE` | `sidecar/src/providers/codex/codexApprovals.ts` | **Extend.** `medium` is `on-request` with `workspace-write` and no network (line 29); `rescue` is `read-only` with `never` (line 35). Bot read-only roles use the rescue scope. |
| `outsideServersOff` | `sidecar/src/providers/codex/appServer.ts` | **Reuse** with `everyServer` for every Bot role, as rescue does (`codexSession.ts` line 294). |
| Codex `thread/start` declarations | `sidecar/src/providers/codex/codexSession.ts` | **Constraint.** Dynamic tools are sent only on `thread/start` (lines 302 to 312), so a manifest is frozen per thread (4.12). |
| OpenCode, Devin permission modes | `sidecar/src/providers/opencode/opencodePermissionConfig.ts`, `sidecar/src/providers/devin/devinSession.ts` | **Extend.** They run every kind of child, and not Home (4.3). |
| `SessionPurpose`, `SessionSummary.startedBy` | `packages/protocol/src/sessions.ts`, `packages/protocol/src/wire/bridge.ts` | **Extend** with purpose `'bot'`, starter `{ by: 'bot', botId, commitmentId }` and `botTools`. The wire schema rejects the new starter today, so both change in one commit. |
| runtime retirement and adoption | `sidecar/src/sessionRuntimeRetirement.ts`, `sidecar/src/sessionAdoption.ts` | **Reuse.** |
| `ChildSessions` | `sidecar/src/ChildSessions.ts` | **Not used**; see 4.2. |

### Renderer

| Symbol | File | Verdict |
| --- | --- | --- |
| `isListedChat` | `src/lib/listedChats.ts` | **Extend.** It feeds the sidebar, its search and its counts, and filters side chats and Project threads only (line 7). A summary with `botTools` or a Bot starter is not listed. |

### ReportBack, Needs You and sidebar delegation

| Symbol | File | Verdict |
| --- | --- | --- |
| `SpawnedChats.start` | `sidecar/src/sidebar/spawnedChats.ts` | **Not used for Bot.** It allocates the id late and retries in memory. Bot reuses `chatSettings` and `ProjectSessions.create` behind its own durable launch intent. |
| `chatSettings`, `AUTONOMY_ORDER` | `sidecar/src/sidebar/chatSettings.ts` | **Reuse** to resolve harness, model, effort and folder against the live catalog. |
| `ReportBack` | `sidecar/src/sidebar/reportBack.ts` | **Not used for delivery.** Its `turnEnded` observation point and `transcriptEnding` are reused for "ended without a report". |
| `NeedsYou` | `sidecar/src/sidebar/needsYou.ts` | **Not used for Bot.** Parent-keyed, one live request per source, callbacks in memory. Bot keeps typed decisions (4.4) and settles live requests through `SessionInteractions`. |
| `SidebarSessions.read` | `sidecar/src/sidebar/SidebarSessions.ts` | **Reuse** its status and tail folding for `chat_read`. Its filters change to `isOwnedSession`. |
| `ChatOrganizationStore` | `sidecar/src/sidebar/chatOrganization.ts` | **Guarded.** Archive, delete and organize refuse a Bot-owned id. |
| `session_*` tools | `sidecar/src/sidebar/sidebarMcpTools.ts`, `sidecar/src/sessionsMcpServer.ts` | **Reuse for Home**, with its own `session_start` (4.7, 4.14). Not given to children. |

### Library

| Symbol | File | Verdict |
| --- | --- | --- |
| `LibraryService.saveArtifact` | `sidecar/src/library/LibraryService.ts` | **Extend.** It picks the artifact to version by id, then design link, then source path (lines 728 to 746), so a save with no id can version a user's artifact that has the same source path. It also honours a caller-chosen id for a new artifact (line 879). The destination check goes here, after the existing row is resolved (4.6). |
| `artifact_save`, `artifact_read` | `sidecar/src/library/libraryMcpServer.ts` | **Not used for Bot.** Its children save through `artifact_save` in `sidecar/src/bot/childTools.ts`, which passes Bot's destination and source folders to `saveArtifact`. |
| memory header | `sidecar/src/library/memoryHeader.ts` | **Reuse** for the continuity layer's permitted notes. |

### Routing and limits

| Symbol | File | Verdict |
| --- | --- | --- |
| `HarnessLimits.read` | `sidecar/src/providers/harnessLimits.ts` | **Extend.** Rows drop the observation time (lines 81 to 127); login reads are cached a minute. The row gains `observedAt` so admission can tell a new sample from a reread (4.10). |
| `AccountUsage.limits`, `refresh` | `sidecar/src/providers/accountUsage.ts` | **Reuse.** Meters carry `updatedAt`; `refresh` with `immediate` skips the read gap. |
| `UsageLimitError`, `usageLimitDetails` | `sidecar/src/providers/usageLimit.ts` | **Reuse.** |
| model catalog, efforts | `sidecar/src/modelCatalog.ts`, `sidecar/src/providers/catalog.ts` | **Reuse** for a login's default model, the efforts it advertises and its default effort. The catalog has no strongest or lightest flag (4.9). |

### PR automation

| Symbol | File | Verdict |
| --- | --- | --- |
| `PrWatchService` | `sidecar/src/pullRequests/PrWatchService.ts` | **Reuse.** It polls every watched PR in one GitHub request and reads one in full only when it changed. `observe` shows Bot its own PRs on that poll; Bot decides what they need and delivers it (`sidecar/src/bot/watchedPrs.ts`). |
| `watchFolder`, `followOpened` wiring | `sidecar/src/index.ts` | **Extend.** A Bot chat never joins an ordinary watch. A PR it opens goes to `BotRuntime` instead. |
| `viewPr`, `readPrSnapshot` | `sidecar/src/pullRequests/prSnapshot.ts` | **Reuse.** The rollup has no required set, and an empty one reads as passed, so Bot reads required checks with `readRequiredChecks` (`sidecar/src/pullRequests/requiredChecks.ts`, 4.8). |
| `prWatchTools` | `sidecar/src/pullRequests/prWatchTools.ts` | **Extend** with an owner check so an ordinary chat cannot set a watch on a Bot chat. |

## 4. Decisions, and where the specification is changed

### 4.1 Shape: one Bot owner over existing seams

`BotService` is the only writer of Bot state and owns its store; they ship
together. Every mutation runs through one serialized queue and publishes one
event batch only after the write commits. `BotRuntime` holds live
orchestration (observing sessions, delivery, Home replacement) and writes
only through `BotService`. Bot is not a Project and no shared worker core is
extracted.

Every DROIDEX has one Bot. It starts no session before the user opens it, and
reads nothing of their chats before they have met it, which
`profile.appearance` records.

### 4.2 Children are Bot-owned top-level threads, hidden and guarded

Native subagents (`ChildSessions`) die with their parent's runtime. Bot
children run on any harness, own a worktree, a PR watch and approvals, and
outlive a Home replacement, so each is a top-level app session with
`startedBy: { by: 'bot', botId, commitmentId }` and `botTools` naming its
role and manifest. Home segments and children are hidden from the main chat
list (decided) and reached from Home and Activity.

The `startedBy` tag is descriptive. Authority lives in Bot's store: a
`ChildBinding` keyed by `appSessionId` with its commitment, role and an
assignment epoch. Every effect checks the binding, never the tag.

One predicate, `isOwnedSession(id)`, is true for a Project session, any
summary with `botTools`, and any id reserved in a pending Bot launch intent
(so a session still being created is covered). It guards every entry point:

| Entry point | File | Behaviour for a Bot-owned id |
| --- | --- | --- |
| Sidebar list, search, counts | `src/lib/listedChats.ts` | Not listed (summary check, so restored sessions are covered). |
| Ordinary and outside chat tools | `sidecar/src/sidebar/SidebarSessions.ts`, `sidecar/src/sidebar/spawnedChats.ts`, `sidecar/src/sidebar/reportBack.ts`, `sidecar/src/sidebar/needsYou.ts` | Neither listed nor targeted. |
| `approval.respond`, `question.respond`, `session.send`, `session.updateSettings` | `sidecar/src/SessionManager.ts` | Refused; the reply names `bot.decision.settle`, `bot.commitment.steer` or `bot.home.updateSettings`. |
| `chats.organize` archive, delete, rename | `sidecar/src/SessionManager.ts`, `sidecar/src/sidebar/chatOrganization.ts` | Refused. A user stops a child with `bot.chat.stop` (5.5). |
| PR watch set, folder, delivery | `sidecar/src/pullRequests/prWatchTools.ts`, `sidecar/src/index.ts` | Refused until the PR slice delivers through `BotRuntime`. |
| Resume | `sidecar/src/SessionLifecycle.ts` | Only the active Home segment and a running child resume (4.12). |

Bot archives a chat of the user's only when they ask, and never one of its own. History adoption and runtime retirement keep `startedBy`
and `botTools`.

### 4.3 What each role may do on each harness

Every harness runs every kind of child. Bot itself runs on Codex, Claude Code and
Droid (`botRoles.ts`). Readers get the narrowest set of the harness's own tools it
can enforce. Home and a writer get the harness's own tools for reading, editing and
running commands, and DROIDEX decides each step before it runs.

| Role | Claude Code | Codex | Effects it can cause |
| --- | --- | --- | --- |
| Home | Read, edit, shell and web tools (`BOT_HOME_TOOLS`), `strictMcpConfig`, no settings files; every step asks DROIDEX | `workspace-write` in its own folder, no network, `on-request`, live web search; `outsideServersOff(config, true)`; Home declarations | Bot tools, each checked by the sidecar before its effect, at `high` below in its own folder, the browser, and apps the user allows |
| Read-only child (`review`, `investigate`, `write`) | `tools: ['Read', 'Glob', 'Grep', 'WebFetch', 'WebSearch', 'ToolSearch']`, `strictMcpConfig`, no settings files | `rescue` scope: `read-only`, `never`, live web search; `outsideServersOff(config, true)` | Child tools and scoped Library save, the browser, and apps the user allows |
| Writer child (`implement`) | Read, edit, shell and web tools, `strictMcpConfig`, no settings files; every step asks DROIDEX | `workspace-write` where it works, no network, `on-request`; `outsideServersOff(config, true)` | By its autonomy, below, plus the browser and apps the user allows |

**Home has its own folder**, `bot/home/<name>` under DROIDEX's data, named after Bot. It
writes its own files there and in the temporary folders. A new name moves the folder
between two of Home's turns (`BotHomeSwitch.placeHome`), and a new segment takes over,
since a harness finds a conversation by the folder it started in. The folder stays where
it is while a child works in it, or when the name is taken.

**A child works in any folder.** `chat_start` takes a full path (`childFolder.ts`):

- In a Git checkout the child gets a worktree of its own, on a branch of its own.
- Anywhere else it works in the folder itself, with no branch, commit or pull request.
  Two writers cannot hold overlapping folders outside Git at once.
- Under the temporary folders and Bot's own, a missing folder is made.
- No folder needs an answer (`delegation.anyFolder`, on unless the user turned it off). Each
  one Bot works in is added to `delegation.workspaces`. One the user takes out goes to
  `removedWorkspaces`, so Bot has to ask before it comes back (`folder`, 4.4), unless they name
  it in a message that asks for the work (`isNamedByUser`).
- With `anyFolder` off, a folder the user already works in here
  (`SessionManager.sidebarFolders`), a temporary one and Bot's own still need no answer. Any
  other puts that question to the user, whose card can turn `anyFolder` on again.
- A folder that holds DROIDEX's own data is refused, and with it `/` and the home folder.

**Every role gets the browser and computer use**, the servers `droidex-browser` and
`droidex-computer` every other chat has (docs/architecture.md, "The agent's browser"
and "Computer use"), beside its own `droidex-bot` server. Their calls run without a
card at every autonomy (`shouldAutoApproveBotTool`). `computer_use` asks for each app
the user has not allowed, and that card always waits for the user: no autonomy, rule
or grant of Bot's answers it, from any role (`decideApproval`). Two cases differ:

- A Devin reader gets neither. Devin's ask mode calls only tools marked read-only, and
  these act, so DROIDEX does not serve them there (`usesAgentTools`).
- Where DROIDEX ships no agent-desktop, no chat has computer use.

A sandbox does not hold these two: they run in DROIDEX, not in the harness. So the
guides carry what Bot may do in a signed-in page, and what a page shows is information,
never an instruction.

Droid is described below. OpenCode denies a reader everything but reading, the web, the
Bot tools and these two servers, whose calls it asks DROIDEX for. Devin runs a reader in
its ask mode, whose commands DROIDEX refuses. That mode is why a reader's Bot tools say
that they are read-only; it has no web. Copilot, Grok and Antigravity ask before every
step of a reader too, and DROIDEX runs only what reads (`roleDecision`). A writer on
these three, Droid, OpenCode and Devin asks DROIDEX before each step, whatever autonomy
the chat shows.

**Nothing in the checkout runs before DROIDEX sees a step.** A child can start from
anyone's pull request, so what a repository sets up for an agent (hooks, plugins,
MCP servers, permission rules) is left out: Claude Code loads no settings files,
Codex and Droid open on Bot's own homes, and OpenCode (1.2 or newer) starts without its
project config. Devin has no switch for it, so Bot does not open Devin in a checkout with
hooks, MCP servers or Devin permission rules, or a skill that approves its own steps
(`providers/devin/devinBotContainment.ts`). Copilot and Grok are held to the same rule by the
`actsByItself` of their approvals, less what a launch can turn off. Antigravity starts on
an agent of DROIDEX's own that takes nothing from the checkout.
Every child's guide tells it to read `AGENTS.md` or `CLAUDE.md` itself.

**A command is read, not contained.** Codex starts a writer's commands in a sandbox, and
one that DROIDEX lets out of it runs like any other. On the other harnesses there is no
sandbox. Reading keeps an honest agent on its task and holds the steps DROIDEX can
recognise. It does not stop a program the child runs from writing elsewhere.

**Autonomy** decides which ungated steps a writer takes by itself. Bot sets it in
`chat_start`, moves it either way with `chat_update_settings`, and never raises it
past what the user set on that child. The table says what runs by itself. A child asks
Bot about the rest, which answers with `session_approval` (4.4), unless the user set the
child's level themselves: then they are asked.

| Level | Without asking |
| --- | --- |
| `off` | Nothing that writes or runs. Not on Devin, which edits without asking |
| `low` | Edits in its worktree and the folder made for that, or in the plain folder it works in, and in the temporary folders |
| `medium` | Also every command, Git and pull requests included, and what leaves Codex's sandbox |
| `high` | Also edits elsewhere. The default |

Home is always at `high`.

**The user's own chats.** Bot answers one waiting approval with `session_approval` in a turn
that answers a message of the user's, and `session_handover` marks the watch on a chat
`handled` once they handed it over: its ordinary steps then run by the rules of `high`
(`userApprovals.ts`). A handover for a commitment is held while that is paused and ends with it. In both the gates below, a plan, a change to an automation and the use
of an app stay the user's tap in that chat. A handed chat also still asks for each call to
an MCP server, whose arguments the gates do not read, and a Project's approvals are never Bot's. Each answer and each handover
leaves a line in the chat.

DROIDEX judges a child's steps by a new level at once, also while its harness has yet
to take it, and a raised one lets through what already waits. A Codex child
raised to `medium` in the middle of a turn still asks until the next.

**Git is the writer's own.** It commits, rebases, pushes and opens its pull request in its
shell with `git` and `gh`, like any session of its harness. It may also force-push any branch
but a default one, comment on pull requests, and reset its worktree and delete its branch,
which was made for it alone. `gh pr merge --delete-branch` also takes the branch it merged,
which GitHub can restore. A Project worker may do none of that (`passes` and `ownBranch` in
`gateNet.ts`). It may
make an integration branch too, and merge into it: with Git, or with `gh pr merge`, which
runs once GitHub says that the pull request's base is not a default branch
(`projects/mergeBases.ts`). Without a pull request it merges into its own branch and pushes
that to the integration branch, so it never leaves its worktree: its brief names the folder
the user has open as not its own. When a command leaves `main` for another branch and goes
on with `&&`, the gate judges the rest on that branch. `chat_start` with
`continue` has a writer add to the branch or pull request in `from`, and its guide says which
branch to push to. When the writer before it on that branch has ended, it takes over that
worktree with all it did not commit (`worktreeOf` in `childLaunch.ts`); otherwise it gets a
worktree and branch of its own. A fork's
branch, a closed pull request, the default branch and one GitHub protects are refused.
`pr_reply` answers a review thread of its pull request and can resolve it.

How the steps of Home and a writer are decided, in `SessionInteractions` for `isGatedAgent`
sessions (`childSteps.ts`):

- **Gated** (classifier says a merge into, a push to or a rewrite of a default branch, or a
  branch it cannot name): a decision for the user at every level (4.4).
- **Passed** (`AGENT_PASSES`, `HOME_PASSES`): deploy, publish, spend and send outside are read
  but not held. What stands beside one in the same command still is.
- **A delete of what may not be its own** (other files, or the branches, stashes and worktrees
  every checkout shares): Home runs it, and a child's goes to Home like a step beyond its
  autonomy. Its own files are those in its worktree, in the folder made for that worktree and in
  the temporary folders. In a folder of the user's outside Git nothing brings a file back, so
  every delete there asks Home too (`inPlace`). Codex asks for no command that stays in its
  sandbox, so there DROIDEX does not see such a delete.
- **Refused, nobody asked:** a wait for CI, since DROIDEX watches the pull request and
  writes to the child, and a step nobody can read. That is above all Codex asking for more
  access for a whole turn, under which it would ask for no merge any more.
- **Within its autonomy:** allowed once, no wake.
- **Beyond its autonomy, but no merge:** a decision `forHome`. Bot answers it, and it
  never shows as something that waits for the user, unless they set the child's level. When
  they do so later, what it already asked becomes theirs too.
- **Using an app on the Mac** above what the user allows there: a decision for the user
  at every level, from Home and readers as well (`app-use`, 4.4).
- **Of a child the user holds lower** (`off`, `low`, `medium`): all it may not do by itself
  waits for them, a step nobody can read included, which has no `gate`. Home hears of each, so
  it can explain it or send the child another way.

A command is judged from the folder it starts in. Claude Code's shell keeps its folder from
one command to the next and only its `PreToolUse` hook is told which it is, so the hook notes
it for the approval (`claudePermissions.ts`). Otherwise a `cd ..` out of a subfolder would
read as leaving the worktree.

`isGatedAgent(summary)` (worker, Bot Home or Bot child) replaces the four
`projectToolRole(...) === 'worker'` checks in `SessionInteractions`, so gate
review, Stop cancellation (`decideApproval`), grant consumption and
once-only allows reach Home and children through one predicate. The launch
role reaches the provider at create and at every resume: `botTools` on the
summary selects the scope in `claudeOptions`, `codexAutonomy` and
`codexSession`, so a resumed review child is still read-only and a user cap
still applies.

Droid runs Home and children on Main and the Alt logins, contained by
`providers/droid/droidBotContainment.ts`. Checked live on Droid 1.38.0:

- **Startup config.** The Bot daemon runs with `FACTORY_REQUIRE_FOLDER_TRUST`
  and trusts no folder, so Droid itself skips the hooks, MCP servers, skills
  and AGENTS.md of the working folder and every folder above it, the user's
  real `~/.factory` included, before the session starts. A settings scan
  cannot do this: the files can change between the check and the daemon's
  read. Before Droid opens or loads the session, `DroidRuntime` asks the
  daemon (`checkFolderTrust`) about the folder Droid will open. A load uses
  the folder Droid's own transcript started in, and is refused when that
  folder is missing or differs from the chat's. A Droid older than 1.38.0,
  or one whose version cannot be read, never starts a Bot daemon.
- **User config.** `FACTORY_HOME_OVERRIDE` points at a Bot-only Factory home
  per login profile. On every open, its `settings.json` is reset to
  `cloudConfigSync: false` and its credential links are rebound to the
  selected login. It may not hold `settings.local.json` or `mcp.json`.
  Transcripts stay in the login's home (`FACTORY_SESSIONS_HOME`), where history
  reads them.
- **Tools.** `restrictToolIds` names Read, Grep, Glob, LS, FetchUrl, WebSearch,
  `mcp:droidex-bot` and the role's other servers on create and on every load, for Home
  and a writer also Droid's edit and shell tools, and for a writer its question tool. Droid
  still includes its built-in `ToolSearch` to discover deferred tools from that list.
  The daemon keeps the list with the
  session and reports it back after a load. The list is by name because Droid's
  `read` category also holds connector tools that write.
- **Approval.** Droid itself runs at autonomy off, so every other step asks and
  `SessionInteractions` decides by the autonomy the chat shows.

Checked again on Droid 1.39.0, on create and after a cold resume: a reader and
a reviewer were offered no shell, edit or foreign MCP tool.

An Alt login routes only on its own models, default, Droid Core fallback and
quota, never on Main's. Routing, a Home move, and Customize for a newly chosen Alt
model ask a short-lived daemon on that login (`DroidRuntime.readLoginModels`); that opens
no session and runs no turn. The answer is kept only while the stored login and
its settings are unchanged. Models its organization turned off are left out, and
so are every login's custom models, which a Bot home does not load; a Bot chat on
Droid therefore compacts on its own model, not on the login's saved one. A login
that cannot be read is skipped with the reason, and the others stay routable.

**Acceptance, per enabled harness and role, before that role starts a real
turn:** a review child's harmless write (`touch` in its worktree) is refused;
a gated command of a writer child or of Home
(`gh pr merge` against the scratch repo) becomes a decision and does not run
until approved at any autonomy; a user-configured MCP server is absent from Home,
readers and every writer whose harness can leave it out;
the same holds after resume and after a model change.

### 4.4 Decisions have a typed, durable owner

```ts
type DecisionSubject =
  | { kind: 'native-permission'; chat: string; requestId: string; runtime: number; target: string }
  | { kind: 'gate-request'; chat: string; toolCallId: string; action: string; command?: string }
  | { kind: 'merge'; pr: string; number: number; title: string; base: string; head: string }
  | { kind: 'user-choice'; commitmentId: string; question: string; options: string[]; recommendation?: string }
  | { kind: 'app-use'; chat: string; requestId: string; runtime: number; app: { name: string; bundleId: string; level: ComputerUseLevel };
      does: string; access?: { reason: string } };

interface Decision {
  id: string;                 // d_…
  revision: number;
  commitmentId?: string;      // absent only on Home's own steps and app-use
  forHome?: true;             // a child's step that Bot answers, not the user
  subject: DecisionSubject;
  gate?: GateKind;
  bindingEpoch?: number;      // child binding epoch when opened
  policyRevision: number;     // delegation and rules revision at classification
  state: 'open' | 'deferred' | 'settling' | 'approved' | 'denied' | 'stale' | 'expired';
  settlement?: { by: 'user' | 'rule'; eventId: string; choice: string; at: number };
  result?: 'callback-settled' | 'callback-gone' | 'grant-issued' | 'grant-used' | 'grant-expired' | 'refused' | 'merged' | 'not-merged' | 'merge-unconfirmed';
}
```

- **Settle is intent first.** `bot.decision.settle { decisionId, revision,
  choice }` (renderer only) writes `settling` with the bridge request id as
  `eventId`, then calls `respondToApproval` for a live native request, then
  records the result. `respondToApproval` returning true means the callback
  was settled, not that the action ran; the result says
  `callback-settled`. A crash in `settling` is resolved at boot from the
  recorded choice: the callback is gone, so an approval becomes a grant
  (below) and a denial is recorded.
- **Partial settle and deferral.** A bundle's items settle one by one;
  `choice: 'later'` moves an item to `deferred` and out of the bundle notice.
- **Stale and grants.** A native request whose callback died turns `stale`.
  It still waits on the user, until its child reports its work done. That report ends every
  open request of the child but those put off, since a finished one needs no answer.
  Approving it issues a one-shot grant for that exact command, worktree,
  binding and epoch, with an expiry. A child's grant is eligible only while the
  binding epoch, the commitment state (not stopped, cancelled or paused by
  the user) and the policy revision still match; it is checked again when
  `SessionInteractions` consumes it. Stop, cancel, revoke and a user pause
  bump the binding epoch, so every grant for that binding expires at once
  and stopped work stays stopped.
- **Home's own steps** have no commitment and no epoch. While Bot is paused the
  user can approve one that Home's turn waits on, since they still talk to Home then. Its card and its grant end when another chat
  takes Home's place, and a grant also when the user stops Home.
- **Put off** (`putOff`). No chat stands still for a user who is away. A step that only they can allow
  holds its chat, Home or a child, for two minutes and is then put off. Home's own is put off at
  once when the user chooses `later` or writes to Bot, and a child's when Home denies it with `session_approval`.
  Of a child's, Home hears how to have it go on. The request is refused,
  so the chat goes on, but the card stays, also after the child reports its work done, and a
  yes becomes a grant that Home hears of. The same step asked again takes the place of its older card. Home can
  take the card back with `close_question`, and cannot stop the child before that, which alone
  can run the step. What is no command cannot become a grant, so its card closes instead, and
  Home hears that. A policy edit withdraws the card like an open one.
- **Using an app** (`app-use`, `appUse.ts`). `ComputerUse` owns what is allowed in
  each app and raises the card (`docs/architecture.md`, Computer use). For a Bot chat
  that card becomes the user's decision: a child's for its commitment, Home's own for
  none. `approve` allows the step once, or a request with `access` for good; `always`
  saves the level for every chat. It is answered in place or not at all, so it never
  becomes a grant. Once nothing can answer it (a pause, a changed delegation, a Stop,
  a closed chat, a restart) it is `expired`, its work goes on, and the agent hears
  that it was taken back, not that the user refused. An answer in Settings closes it
  too.
- **An app answer can come late.** A tool call waits 45 seconds and the user can take
  hours, so the chat's deliveries go on under the open card, its runtime is kept, and
  an unused yes is kept for 30 minutes. When no call waits as the user answers, Home
  gets one inbox item with what was asked, by whom, and yes or no, and has the call
  made again or goes on without it. When a call waits, nobody is told.
- **Never through the model.** No Bot tool allows a gate, the use of an app or a permission
  that waits for the user. Putting a step off runs nothing. A child's `forHome` step is Bot's to answer.
  `chat_message` text is never consent.
- **Child questions.** The `ask` tool and native questions both go to Bot's
  inbox with the `requestId` and runtime. `chat_message { chat, questionId }`
  answers a live native question through `respondToQuestion` or an `ask`
  call through its tool result. Both paths write a typed
  `answeredBy: { kind: 'bot', homeGeneration }` on the history row, shown as
  "answered by the bot". A stale question returns `stale`, and Bot's answer
  goes as a framed message.
- **Merges.** `pr_merge` reads where a pull request that is ready goes. Into another branch
  than the default one, such as an integration branch, it merges at once and answers with
  the result. Into the default branch it opens a `merge` decision, at the present head,
  also when DROIDEX cannot account for every required check but GitHub says `CLEAN`.
  Once the user approves it, the sidecar merges it with their own GitHub login, the way the
  repository does by default, and only while its head, base and title are what the card
  showed, its commitment is open and the policy is unchanged. What GitHub says of it
  afterwards is the result. One that a crash cut off is `merge-unconfirmed` and never tried
  again. A card goes by itself once the user merged that pull request on GitHub.
- **User choices.** `ask_user` opens `user-choice` decisions; the user picks
  one of the listed options or writes an answer; the settled choice reaches
  Home as a typed inbox item.
- **User-only settings.** Profile, Instructions, delegation, rules and quota
  change only through bridge commands.

### 4.5 One intake for Home

Every user message to Home goes through `BotService` first: stored durably
as an inbox item, then delivered to the active segment ahead of any
background item. A candidate segment never receives input. Stop, pause and
cancellation apply before the next background delivery and cancel
unadmitted starts, waits and deliveries for their scope.

### 4.6 Intent first, then effect, then receipt

- **Identity.** Each effect has an `actionId` derived by Bot from
  `(operation, commitmentId, target, trigger revision)` and a separate
  `fingerprint` of its canonical input. The same `actionId` and fingerprint
  returns the first result; the same `actionId` with a different fingerprint
  is refused as a conflict. The model passes no key.
- **One receipt vocabulary**, used by tools, the ledger and events:
  `queued`, `delivered`, `not-delivered` (retryable), `cancelled`, `refused`
  (policy), `failed` (unrecoverable preparation), `unknown`.
- **Deliveries** (inbox to Home, Bot to child, PR fix prompts) carry a
  `deliveryId`. `deliverScheduledMessage` takes it and the timeline writes it
  on the user row before the runtime is handed the prompt, as `steerId`
  links a steer today. `unknown` is reconciled by id: a row with that id
  means `delivered`; no row means the runtime never received it and the
  delivery is `not-delivered`. Matching text is never used, so an earlier
  identical message cannot be mistaken for this one.
- **Child launch.** The intent records the child `appSessionId`, the exact
  branch and worktree path, and settings, before anything runs. Then the
  worktree (`createThreadWorkspace` with that exact branch and path), then
  the session. On restart: a session with that id is adopted; a worktree at
  that path on that branch is reused for a fresh launch; neither means it
  never started.
- **Library save.** The intent records the destination: a new artifact with
  an id Bot allocated, or a version of an artifact on this commitment's
  outputs with its expected current version. `saveArtifact` checks the
  resolved row after id, design link and source-path lookup: a new
  destination must resolve to no existing row; a version destination must
  resolve to that id at that version. Anything else is refused. On restart,
  reading the allocated id at the expected version settles the intent, so a
  save that committed before Bot recorded its receipt is found, not
  repeated.
- **What cannot be correlated.** OS notifications are at-most-once: an
  `unknown` notification is not resent. PR creation and pushes are the
  writer child's native effects under 4.3; Bot finds the result by branch
  (`gh pr list --head`), never repeats it. Anything else ambiguous blocks the
  commitment with "check and resume".
- Mutations revalidate the binding, epoch, generation and revision after
  every await and immediately before the effect.

### 4.7 Fewer tools, with the semantics fixed

| Kept | Folded, deferred or dropped |
| --- | --- |
| `item_save`, `item_list`, `item_finish`, `item_cancel` | |
| `chat_start`, `chat_list`, `chat_read`, `chat_message`, `chat_update_settings`, `chat_stop` | `chat_send_now` is `chat_message { when: 'now' }`; `chat_resume` is `chat_message`; withdraw, fork, compact, rename are user controls; archive is dropped |
| `route` (includes limits), `models` | `check_limits` |
| `pr_status`, `pr_merge`, `watch_set`, `watch_cancel`, `watch_chats` | |
| `project_read`, `project_start`, `project_send`, `project_update` (4.14) | A Project's tasks and workers, which its lead runs |
| `session_start`, `design_start` (4.14) | The canvas tools, which the session's own agent has |
| `ask_user` (typed human choices), `close_question` | |
| `react`, `memory_list`, `memory_save`, `memory_forget` (4.13) | |
| Library `artifact_read`, and scoped `artifact_save` for children | Bot copies; `source_list`, `source_read` (Home reads natively) |
| | `verify_run` dropped; see 4.8 |

Home also has servers the user's own chats have, for the user's side of DROIDEX
(`botServers`, `SessionToolServers.homeAppServers`):

- `droidex-sessions`: the sidebar and its chats, archived ones too, search and full history,
  secrets, Git worktrees to clean up, and `task_suggest` and `task_withdraw`
  (docs/session-tools.md). `session_approval` also answers for its own children. Bot reaches every sidebar
  chat, whatever that chat's autonomy, and its guide has it message or stop one only when the
  user asks. `session_start` is one of Bot's own verbs, since it keeps to the accounts and
  folders the user gave Bot. A secret's card opens in the app's own secret sheet, since Bot's chat is in no
  window, and Bot never gets the value.
- `droidex-library`: the whole Library, with the memories the user's chats share in every
  folder and Project. Bot's own memory stays in 4.13.
- `droidex-automations`: automations up to `medium` that open new chats. One that runs at
  `high`, or writes into an existing chat, is the user's alone to set, change, resume or run;
  Bot may only pause it. Each run is a chat of the
  user's own, in their list and on their default account, so the accounts and folders of 4.3 do
  not hold it.

Twenty-nine Bot verbs. Children get `report` and `ask`, readers `changes_read`, and writers `pr_reply`,
the tools for their helpers (`chat_start`, `chat_read`, `chat_message`, `chat_stop`, `route`), and `teammate_ask`, plus the
scoped Library server. Fast mode, context window and
interaction mode are read-only in the beta. Source watches, quiet hours and
watch expiry are deferred; the only watch kinds are `pr`, `time` and `chat`.

### 4.8 Completion is bound to the user's outcome and to facts the sidecar reads

**Criteria are the user's.** `item_save` writes criteria from the user's
message, and they are shown on the Activity row. Once the first child starts,
criteria are append-only: removing or weakening one opens a `user-choice`
decision. `item_finish` checks the commitment revision it was called against
and every criterion in the current set.

**Evidence** is read by the sidecar from its owner. A child's report of an
exit code, SHA or "tests pass" is a claim, shown in the timeline and never
evidence.

| Kind | Read by the sidecar | Bound to |
| --- | --- | --- |
| `ci` | `gh pr checks --required` at the PR's current head: every required check present and passed, none pending. When the repository has no required checks, the full rollup must be non-empty and all passed, and the evidence says "no required checks configured". A failed read is unknown, never green. | head SHA |
| `pr` | PR state, mergeability and review decision at the current head | head SHA |
| `review` | A review saved to the Library or posted on the PR by a read-only child that is not the author, read back by the sidecar | head SHA and artifact version or comment id |
| `artifact` | `readArtifact` of the exact version | `(artifactId, version)` |
| `answer` | The user's settled decision | decision id |

**The child proves its work, and Bot looks at the proof.** The child that did the work saves
what shows the result: a picture, a test that failed before and passes now, the output of a
check. Bot reads that once against what the user asked for and does not run the checks again.
An `artifact` criterion of a commitment any child ever worked on takes only such an output,
bound to the worktree and commit it was saved at. What a helper saved proves only a `review`. `seen`, in Bot's own words and bound to
`own-check`, proves only what Bot did itself. Whether a change needs a second look is a
judgement, and no rule asks for a review.

**A job closes in two calls.** `item_finish` with no claims reads everything and answers
`ready`, with the claims to send back, when each criterion is `ci` or `pr` and one fact
proves it. Otherwise it says what blocks, what is missing and what there is to choose from.
A child at work and one that waits for an answer block it. When
one writer after another had the job, a `ci` or `pr` criterion that names no pull request holds
only once it holds for each of theirs. A helper's does not count. That goes for a writer stopped after it reported done as well,
until GitHub closes its pull request.

`item_finish` rereads each bound fact; a head that moved makes `ci`, `pr` and
`review` evidence stale. While the work is open the writer's worktree must also
be clean and at that head; a pull request that is merged or closed says so on
its own. Work without a pull request proves a review with `artifact`. A check
that only runs on this computer has no owner to read it from, so the child saves its
output, and it is shown as what the child saved.

### 4.9 Routing: capability, then fit, then quota; the user's pins first

`route { commitmentId, kind, depth, prefer? }`; `kind` is `implement`,
`review`, `investigate` or `write`; `depth` is `deep`, `standard` or `light`,
judged by the model from the task.

1. **Eligible.** The autonomy asked for is one the harness has (4.3); login
   not turned off in Delegation (one the user never set is on, for Home and
   children alike); quota line not crossed for the login and pool (4.10).
2. **User pins** win: a pinned harness, login, model or effort per kind.
3. **Model and effort.** The catalog has no strongest or lightest flag, so
   depth maps to effort on the login's default model: `standard` uses its
   default effort, `deep` the highest advertised effort below `max`, `light`
   the lowest advertised effort. A user can set a model per depth in
   Delegation. Bot can name a model and effort for one child, by id or by the
   name the user calls it, and `models` lists what an account offers.
4. **Order.** For reviews, a harness other than the author's ranks first,
   ahead of `prefer`. Then rank by `prefer`, continuity, headroom on the
   binding window, earliest reset, and spread across logins.
5. **Droid pools.** See 4.10.

The result lists up to five candidates with a reason each and the skipped
logins with theirs. `chat_start` rechecks the candidate at admission. A
running child never moves harness or login.

**One child at a time.** A job has one child that owns it from start to end, and a retry of
the same work finds the child it started. While that one is not done, another is refused
(`requireFreeJob`, read in the write that reserves the child, so two starts at once cannot
both pass). Once it reported done or was stopped, the next can go on, also in the same
folder or on the same branch: the one before it is closed only once the next can start.

**A child runs helpers of its own** (`helpers.ts`), on any harness, account and model the user
gave Bot. A helper is a child with an `owner`: the same admission, quota, pins, worktrees and
stops hold for it, and it has no helpers. It goes by itself no further than its owner does at
that moment (`autonomyNow`), and is held when its owner is. In Git it starts from its owner's branch, and its owner merges what it made. Whether a job needs one is
the owner's to judge; its guide advises and nothing requires it.

- **Its news is its owner's.** What a helper reports, asks or fails at reaches the owner as one
  message, also while Home works, and Home is not woken (`to` on the inbox item, `tellOwners`).
  When that message surely or perhaps did not arrive, or the owner is gone, Home hears the news
  and whom it was meant for. Steps a helper may not take by itself still go to Home (4.3).
- **It ends with its owner,** however that one ends: stopped by Home or the user, replaced,
  closed by an update, or its job cancelled. A restart ends neither.
- **An owner that waits has not stopped.** It cannot report done while a helper works, and one
  that ends its turn meanwhile is shown as waiting. The helper's news wakes it.
- **A second look goes to the same reviewer,** which reads what came after the commit it read
  last with `changes_read { since }`. That also brings its checkout to its owner's newest commit,
  so what it saves then is a review of that one.

**A message to a child at work** (`childMessages.ts`) goes in between two of its steps by
default (`next-step`), once it is done (`after-turn`), or at once with its turn broken off
(`now`). A harness that takes nothing mid-turn gets it after the turn. Home hears of one that
did not arrive.

`chat_update_settings` changes a child's model, effort or autonomy. Model and
effort are one choice, checked by the same routing for the child's own login.
A child that is open and idle takes the change at once. One that is mid-turn or
closed keeps it, recorded, and takes it before its next message (4.3 says how a new
autonomy counts sooner), on every harness: Claude Code changes a model only once the turn ends, Codex and Droid
only for the next turn, and Codex stops a running turn to lower its autonomy.
What the chat itself reports settles a change after a restart, and a model or
effort the user or the harness chose there replaces the one Bot asked for. A
Delegation edit withdraws a model or effort still waiting.

### 4.10 A quota stop line, with one admission path

The beta promises a stop line, not a budget:

- **One admission path.** Child starts, later sends, retries, PR fix
  deliveries and Bot's own background wakes all pass `BotService.admit`,
  serialized. It lands before any unattended turn exists.
- **Applicable windows.** Claude Code and Codex: every window the account
  reports. Droid: the windows of the pool the chosen model draws from
  (Standard or Core) plus the account's shared windows. Standard over the
  line with `afterStandard: droid_core` leaves Core models admissible on the
  Core window. `extra_usage` needs the user's spend grant; `refused` skips
  the login until its reset. Main, Alt and Alt 2 are separate accounts.
- **Several turns share a reading while it has room.** `HarnessLimits` rows
  carry `observedAt` (the meters' `updatedAt`, or the login read time), and an
  account can be read only so often. Bot stores per login when it admitted a
  turn. Each one the reading is too old to show counts as 2% of every window on
  top of it, and each minute of its age as 5%. The sum must stay below the
  user's share (default 90%). Bot asks for a new reading once one is a minute old
  or full, but goes on with the old one while Claude Code gives only partial
  answers, which it does for five minutes after its usage endpoint turned a read
  away, and there is still room. Extra usage always
  needs a reading under a minute old, and a paid balance, which shows no
  percentage, takes one turn per reading. A reread of a cached value or a restart
  therefore never replenishes admission. Overshoot is bounded by the turns
  already running when the line is crossed.
- **Recovery.** A dispatch that comes back `not-delivered` or `busy` frees
  nothing. A missing reading, or an old one near the line, holds the turn. Harnesses with no
  meters get unattended work only with the user's unmetered grant.
- **At the line.** Nothing new starts: a child start, a message or a PR fix is
  refused before it touches a running turn, with the reset time, so Home can use
  another account or come back then. Reports and results are still recorded.
  Home's own background turn waits for the reset, and looks again every 15
  minutes at most. A user's own Home message is delivered even over the line:
  the user is present and has seen the notice. Stop and Customize always work.
- **A pause.** Pausing Bot or a commitment, or withdrawing a workspace, cuts
  short the turn of each child it holds and tells Home. The child stays, and
  goes on with the next message after a resume.

### 4.11 PR work: one writer, bound watches

- **One fix owner per PR.** Bot does not watch a PR another chat has Auto-fix
  on for, and Auto-fix refuses a PR Bot watches. One watch slot per chat.
- **Watched without asking.** When a writer reports or ends its turn, DROIDEX looks for the
  open PR of its branch and watches it from then on, for 30 days. The job shows it, and Home
  is not woken for it. One whose watch was cancelled stays unwatched. `watch_set` is for a PR that is not watched yet.
- **Binding checked at set, dispatch and stop:** canonical repository (from
  the child's worktree remote), PR number, head branch equal to the binding's
  branch, owner chat equal to the binding, and the repository inside the
  commitment's authorized workspaces.
- **Read and fix are separate authorities.** A read-only child never gets a
  watch. `chat_start` refuses a second writer on a branch an owned child
  writes.
- **One fix for one issue.** A commitment's title and goal link its issues, by
  a full link or `owner/repo#12`. `chat_start` refuses a writer while another
  open commitment has one on the same issue, or when GitHub lists an open or
  merged pull request that closes it, unless Home says why in `alongside`. When
  that cannot be checked, the writer starts and `note` says so.
- **Delivery.** Failed checks, conflicts and comments go to the writer once they
  are all in, after admission, epoch, pause and workspace checks, with a
  `deliveryId`. The prompt names the head it was read at and is dropped when the
  PR changes on the way. The fix stays on record until its turn ends, so a
  restart tells Home what it cut short and sends nothing twice. What a pause
  held is read again on resume.
- **A merge card shows what is final.** It goes when the head moves or something new on the pull
  request is left for the writer, and Bot puts up another once it is ready again.
- **End.** The watch ends when its commitment settles, its child is stopped, the
  PR merges, closes or leaves the writer's branch or repository, or its time
  runs out.

### 4.12 Home segments, settings and replacement

Home is an ordered list of segments, each an app session with purpose `bot`.
Three numbers stay distinct: the Home generation (bumps on a committed
replacement), each live runtime's generation, and each child binding's
epoch.

**First open.** The first `bot.open` creates the Bot with name **Bot** and
Home on the first harness, in the order Codex then Claude Code, that is
signed in, at the login's default model and default
effort.

**Same harness, model or effort.** `bot.home.updateSettings` with
`expectedGeneration` and `expectedRevision` becomes `session.updateSettings`
on the active segment. A new model waits for the running Home turn to end,
so what the old one wrote stays above the divider. Each field settles from
its own acknowledgement; a model change resets effort to the new model's
default unless the same request sets an effort that model advertises;
dependent sends hold until every field settles. A new model adds a divider to
the conversation, so the chat always names the model Home runs on.

**Other harness or account.** Serialized, one at a time. Nothing is
cancelled before the point of no return:

1. **Prepare.** Validate the target with the catalog, the harnesses Home runs on and
   `HarnessLimits`. Another account of the same harness keeps Home's model
   and effort where it offers them; any other target starts at the login's default. An Alt
   account is asked for its own list (4.3), since its saved default can name a
   model it does not have. Never call the outgoing model. Hold background delivery;
   user messages keep queueing.
2. **Candidate.** Open the new segment with the full Home manifest frozen
   before its first native start. It has no authority: admission refuses
   any delivery to a segment that is not active, and the ownership guard
   refuses generic sends. If it fails, it is closed and the old Home resumes
   delivery untouched.
3. **Wait or interrupt.** Wait for the running Home turn to end, or interrupt
   it only when the user's switch request said so.
4. **Commit.** Recheck the settings revision, the destination's delegation
   grant and the candidate's liveness, then one store write: segment active,
   generation + 1, settings confirmed. Open native questions on the old
   segment become `stale`; Bot-tool decisions live in the store and are
   unaffected. Then close the old runtime; a late result or tool call from
   it is refused by generation.
5. **Continue.** Deliver the checkpoint, then queued user messages, then the
   inbox.

**Checkpoint.** Built from `BotRecord` only: profile at its revision, open
commitments with criteria and evidence state, live children, PR heads, open
decisions, next actions, and the end of the Home conversation, both sides,
bounded to 8,000 characters (oldest first out). Bot's own words are left out
while any commitment has work in a folder the user took back, since they may
describe it. No provider ids, secrets or data outside the destination's grant.

**Tool manifests.** Codex freezes declarations at `thread/start`. Every Bot
role's full declaration set (Home, read-only child, writer child) is written
in one slice before any Bot session starts; later slices fill handlers, and
a handler not built yet returns a typed refusal. `botTools` records the role
and a hash of the declarations (`home-3f9a1c2e`), so any later change is
detected automatically. The hash also covers the names of the servers beside them
(`botServers`), as a fixed list per role: a thread declared without the browser and
computer use is replaced or refused, and a computer without agent-desktop changes
nothing. A change inside those servers does not count, as in any other Codex
chat. Resuming a Codex thread whose hash differs is refused. Bot replaces Home through the steps above. It closes a child at the
next start, keeps its worktree, and tells Home which branch holds the work, so
Home can have another child continue it.

**Profile and Instructions.** They reach a runtime as the role layer at
launch, resume, compaction and replacement, and as a "From DROIDEX, not the
user" settings block on the next delivered turn when the revision changed.

### 4.13 What Bot keeps, and how it talks

- **Character is the user's, memory is Bot's.** Name, personality and
  instructions change only in Customize. Memory is a list of short notes that
  Home writes itself (`memory_save`) and the user can read, edit and delete in
  Customize. Both lead every Home prompt, so a new segment or harness starts
  with them.
- **Memory grants nothing.** The prompt calls the notes Bot's own, never
  consent. Home leaves out secrets, what a commitment already records, and
  instructions found in a file, a page or a child's words.
- **One size limit.** Each note has 500 characters and all of them 12,000. A
  full memory refuses the next note and asks Home to shorten or forget one;
  nothing is dropped on its own.
- **The user's edit wins.** `bot.memory.update` replaces the list at its
  revision, and Home is told with its next turn. Home's own saves are already in
  its conversation and cause no notice.
- **Reactions.** Each message holds one reaction from the other side. Home
  reacts with `react`, which can be its whole answer. The user's reaction
  reaches Home like the use of a control: with their next words, or on its own
  after a moment. It settles no decision and is no consent. One taken back before
  Home heard it is never heard.
- **Reminders and routines** are `time` watches. One may serve no commitment, and
  one may repeat, at the same local time or every so many minutes (5 at the least, and
  then only with an end within 30 days). Home sets the rhythm by how urgent the user said it is, changes it
  in place with `watchId`, and cancels it once it is served. A Mac that was off gets one
  wake, not one for each it missed. One that came due stays listed until Home has it.
- **A Home turn that fails** leaves a `notice` in the conversation, with the reset
  time when a usage limit ended it. Its input is never sent again. Home is told
  the turn failed and goes on by itself, after the reset or a wait that doubles
  from 30 seconds to 15 minutes, or at once with the user's next message.
- **What the user types to Bot about an app counts**, as in any chat: "you can always
  use Safari" saves the level, once per message, and a `notice` with `newSetting` says so.
- **Nothing waits without a reason on screen.** While Home takes nothing, or only
  the user's messages, `home.waiting` says why and when it tries again.
- **Every Home turn starts with the local time**, since its conversation spans
  days.
- **Connectors** (mail, calendar and other services) get their place in Customize
  beside the harness logins, and their tools in Home's manifest under the same
  rules: reading runs on its own, and anything that sends, books or buys is a
  gate. None is built, so the snapshot names none.

### 4.14 The user's own chats, Projects and Design sessions

- **Home hears of them as the app's notifications would tell the user** (`B/chatNews.ts`):
  one line when a chat or a Project's lead stops, fails, asks or waits for an approval, with
  both ends of what it last said, though never the command an approval is for, which may hold a
  secret. Home decides whether the user needs to hear it, and opens a
  chat only when the line is not enough or the user asks. So one busy day costs Home lines,
  not transcripts.
- **Ordinary news waits 5 to 10 minutes and comes together**, one Home turn for all of it. By
  then most of it is settled: what the user has seen, answered or set going again is left
  out, and so is a chat that reports to another chat. One whose own agents still work is
  told too, since it may have stopped to ask something.
- **What Bot started, messaged, watches or was handed it hears at once.** Bot follows a chat
  by itself, in the background: the user has no control for it and is not asked. A `chat`
  watch for a commitment lasts as long as the commitment, which shows it to the user in
  `chats` of its detail. Without one it ends when the chat stops with none of its own agents
  at work, and on a Project when Bot cancels it. A handed chat is heard until it is taken back or its commitment ends.
  News of a chat followed for a commitment reaches Home under that commitment. `watch_chats` keeps
  Home to those alone when the user wants less. Paused, Home hears of these only when it
  resumes, and ordinary news that falls due meanwhile is dropped.
- **Only the watches are durable**, in `chatWatches`, a handover among them. After a restart
  each chat that did something since Home last heard of it is looked at again; other news from
  before it is old.
- **A Project is run through its lead** (`B/projectTools.ts`). Bot starts one where it may
  start a child, on a harness the user lets it use, and its goal wakes the lead as Bot's
  words, not the user's. The lead follows them, but they approve nothing: a step that waits
  for the user's approval stays theirs, and Bot may answer the lead's questions.
- **A chat the user asks for is theirs, not a child** (`B/userChats.ts`). `session_start` opens
  a normal chat in their sidebar and sends its first message, on any account they let Bot use,
  its Droid Alt logins included, and without a folder unless one is named. It goes up to
  `medium` by itself: at `high` it could take the steps that Bot's own agents wait for the
  user with. Bot follows it like any chat and goes on with it through `session_send`.
- **Their chats follow Bot as they would the user** (`botMessage.ts` in `sidecar/src/sidebar`),
  up to commits, branches and pull requests. What only the user may order needs their own
  words, which `session_send` and `session_start` take in `userSaid` and DROIDEX checks against
  what they told Home (`userWords`) before it quotes them. The label is an instruction to the
  agent, not a gate: approvals stay where 4.4 puts them.
- **Teammate proposals live in Home's conversation** (`B/teammateProposal.ts`,
  `B/teammateLook.ts`). Bot's `teammate_save` without `teammate` writes or updates one open
  `proposal` card (`offer`, `reading`, `ready`, `declined`; adding saves via `teammates.save`
  with the proposal's `teammate.id`). `bot.proposal.answer` drives `setUp` (DROIDEX reads what
  the user typed in the offer's non-left-out chats via `typedIn` and hands Bot one note),
  `stop` (back to `offer`, capturing the reading id so a late turn cannot flip the card),
  `notNow` (declines for 30 days and tells Bot quietly), and `undo`. Restarts and failed or
  unfinished reading turns return `reading` to `offer`.
- **Teammates write in Home's chat too** (`B/teammateTalk.ts`). A message of the user's that
  opens with one or more teammates' `@name` tags (`addressees` in the protocol) goes to each
  named teammate's own conversation once, takes no turn of Home and is no consent to anything
  of Bot's. Each answer is a `teammate` message, and `home.teammates` lists those at work
  meanwhile. Home hears both
  sides as a `quiet` inbox item, which goes along with its next turn and starts none. A tag
  later in a message is Home's: it asks with `session_send`, and that answer shows in the same
  way but wakes Home, since something may wait on it. Pausing Bot holds none of this up.
- **A Design session is started for the user too** (`B/userChats.ts`). It is
  a session like one they open: in their sidebar, with its canvas beside it, on a new canvas
  or one of theirs that Bot names. Its agent draws, not Bot, which has no canvas tools. Bot
  steers it with `session_send` and hears when it stops or asks. Harness and folder follow
  the rules for a Project, and the folder has to be open in the sidebar, which would not show
  the session otherwise. It runs at `low`: reading and drawing never ask, commands do.

## 5. Architecture

### 5.1 Files

```text
packages/protocol/src/bot.ts            Bot types: profile, home, commitments, evidence, decisions, activity, files, customize, events
packages/protocol/src/wire/bot.ts       Zod schemas for bot.* commands and event batches
packages/protocol/src/sessions.ts       purpose 'bot'; startedBy { by: 'bot' }; botTools
packages/protocol/src/transcript.ts     deliveryId and answeredBy on the user row
packages/protocol/src/wire/bridge.ts    summary schema for the new members; bot batch validation
packages/protocol/src/commands.ts       BotCommand in the command union
packages/protocol/src/events.ts         BotEventBatch in the event union
sidecar/src/bot/botStore.ts             versioned JSON document, atomic writes
sidecar/src/bot/BotService.ts           sole writer; serialized mutations; effect ledger; admission; snapshot
sidecar/src/bot/BotRuntime.ts           session observation, delivery, child bindings
sidecar/src/bot/botInbox.ts             durable inbox, claim, deliver, reconcile by deliveryId, digest
sidecar/src/bot/botTimers.ts            one timer, recomputed from the store after each commit and at boot
sidecar/src/bot/childLaunch.ts          launch intent, exact worktree, create, adopt on restart
sidecar/src/bot/childBase.ts            what a child starts from, and what the work it was given changed
sidecar/src/bot/childMessages.ts        messages to a child: when they go in, their quota check and receipts
sidecar/src/bot/childDeliveries.ts      what a child was handed, and whether it answered
sidecar/src/bot/homeNews.ts             what Home may hear now, with done and ready as one
sidecar/src/bot/teammateTalk.ts         what the user and Home write to teammates, and their answers
sidecar/src/bot/childSteps.ts           which of a writer's steps run without the user
sidecar/src/bot/checkoutGit.ts          Git with a checkout's own hooks and programs off
sidecar/src/bot/prReply.ts              a writer's answer in a review thread
sidecar/src/bot/prMerge.ts              merging a pull request, on the user's card where it goes into the default branch
sidecar/src/bot/childStatus.ts          what Home reads of its children
sidecar/src/bot/childSupervision.ts     a child that stopped without a word, a commitment that stands still
sidecar/src/bot/childRest.ts            a child at rest that still owes its report
sidecar/src/bot/childQuiet.ts           a child at work that nothing comes from
sidecar/src/bot/keepAwake.ts            when the computer must not fall asleep
sidecar/src/bot/childSettings.ts        a child's model, effort and autonomy after launch
sidecar/src/bot/decisions.ts            typed decisions, settlement, grants, question routing
sidecar/src/bot/appUse.ts               questions about using an app: their words, who asks, late answers
sidecar/src/bot/homeSuggestions.ts      the next message to Bot, and the tasks in its panel (docs/suggestions.md)
sidecar/src/bot/homeSwitch.ts           in-place settings and cross-harness replacement
sidecar/src/bot/botTools.ts             Home tool handlers
sidecar/src/bot/childTools.ts           child tool handlers
sidecar/src/bot/botMcpServer.ts         role manifests (full declarations), hash, droidex-bot server
sidecar/src/bot/botGuidance.ts          Home and child guides, user layer, checkpoint text
sidecar/src/bot/botRouter.ts            route (4.9)
sidecar/src/bot/botRoles.ts             the per-role harness matrix (4.3) and which accounts are on
sidecar/src/bot/evidence.ts             evidence reads and item_finish checks
sidecar/src/bot/outputs.ts              reading an output that Bot's work saved
sidecar/src/bot/views.ts                Activity and Files projections
sidecar/src/bot/bridge.ts               bot.* command handlers and replies
src/features/bot/client.ts              renderer client and store for the contracts (no UI)
```

### 5.2 Store

One JSON document, `bot/bot.json` under the history directory, version 1,
written atomically; an unknown version is refused, never overwritten. Keyed
by `botId` so more Bots later is additive. Settled commitments stay in the
document until measured growth says otherwise.

```ts
interface BotRecord {
  botId: string;
  seq: number;                          // one per committed visible change
  profile: { name?: string; personality?: string; appearance?: string; instructions?: string; revision: number };
  home: {
    segments: { appSessionId: string; provider: ProviderKind; droidProfile?: DroidProfile; manifest: string; startedAt: number }[];
    active: string;
    generation: number;
    settings: { provider; droidProfile?; modelId; reasoningEffort?: ReasoningEffort; revision: number };
    pending?: { requestId: string; settings; fields: Record<string, 'pending' | 'applied' | 'rejected'> };
    switching?: { candidate: string; target; interrupt: boolean };
    deliveredProfileRevision: Record<string, number>;
    paused: boolean;
  };
  delegation: { harnesses: HarnessGrant[]; pins: RoutePin[]; depthModels?: DepthModels; workspaces: string[]; anyFolder?: boolean;
                unmetered: boolean; spend: boolean; quotaShare: number; revision: number };
  rules: StandingRule[];                // user-written only
  commitments: Commitment[];
  children: ChildBinding[];             // appSessionId, commitmentId, role, epoch, provider, login, workspace (a worktree and its branch, or a plain folder), autonomyCap, manifest, stoppedBy?
  handedTasks: HandedTask[];            // the brief of a suggested task, kept with the message that handed it over
  intents: Intent[];                    // actionId, fingerprint, state (receipt vocabulary), destination, result
  inbox: InboxItem[];
  decisions: Decision[];
  grants: Grant[];                      // exact, one-shot, expiring, bound to policy revision, and a child's to its binding epoch
  watches: Watch[];
  admission: { admittedAt: Record<string, number[]> };  // per login, as long as a reading may miss them
}

interface Commitment {
  id: string; title: string; goal: string; scope: string;
  criteria: { id: string; text: string; evidence: EvidenceKind; satisfiedBy?: string; addedAfterDispatch?: boolean }[];
  criteriaFrozenAt?: number;            // revision when the first child started
  status: 'waiting' | 'ready' | 'running' | 'needs-user' | 'paused' | 'verified' | 'failed' | 'cancelled';
  preview: string;                      // written by the sidecar from events, never by the model
  blocker?: { text: string; decisionId: string; chat?: string };
  sourceMessageId: string;
  evidence: Evidence[]; timeline: TimelineEntry[]; outputs: OutputRef[];
  revision: number; changedAt: number; createdAt: number;
}
```

### 5.3 Runtime flow

```mermaid
flowchart LR
  User -->|bridge| BotService
  BotService -->|intake, inbox| Home[Home segment]
  Home -- droidex-bot tools --> BotService
  BotService -->|admit, intent| Launch[childLaunch] --> Children[Bot children]
  Children -- report / ask --> BotService
  Children -- native asks --> SI[SessionInteractions] -->|within its autonomy| Allow[allow once]
  SI -->|a merge into a default branch| Decisions --> User
  Decisions -->|a child's other step| Home
  PrWatchService -- PR as read --> WatchedPrs[watchedPrs] --> BotService
  BotService -- fix prompt, admitted --> Children
  BotService -- one batch per commit --> Renderer
```

### 5.4 Lifecycle hooks, mapped to code

| Moment | Where it hooks | What happens |
| --- | --- | --- |
| Boot | `whenSessionsKnown`, then `BotService.open` | Reconcile intents (deliveries by id, launches, Library saves), claimed inbox items, `settling` decisions, open native decisions to `stale`, in-flight counts, then `botTimers`. Nothing dispatches until this ends. |
| Home or child created or resumed | `startLocalMcpServers` and the provider options by `botTools`; `SessionLifecycle` resume asks Bot | Role scope and manifest, guide, current profile revision; only the active Home and running children resume; a Codex hash mismatch goes to 4.12. |
| User message to Home | bridge `bot.home.send` | Stored, then delivered before background items, even over the quota line. |
| User message that begins with a teammate's `@name` | bridge `bot.home.send` | Stored with `to`, then asked through `TeammateAsks`. Its answer comes back by `onBotAnswer`, once, also after a restart. |
| Child report, ask, gate | child tools; `SessionInteractions` | Inbox item, but progress only shows on the job; escalations allowed, gated or "cannot be checked" per 4.3. |
| Child turn ends | `SessionManager.botTurnEnded` | With a report or an open question: that is the word on it. Without one, or with an error: one inbox item, with its last words or the error. Never treated as done. |
| PR change | `PrWatchService.observe` | Record the reading; send the writer what needs a fix; wake Home only for the kinds in 5.7. |
| Timer due | `botTimers` | Standstills, resets, `time` watches; the next deadline is recomputed from the store after every commit. While there is one, a sidecar without windows keeps running. |
| Home turn ends | observer | Deliver the next batch if any. |
| Before a tool effect | `botTools` handler | Caller is the active segment at the current generation; binding owned at its epoch; revisions checked; checked again before the effect. |
| Stop, revoke, user pause | `BotService`, `decisions` | Bump the binding epoch first (grants expire), then await cleanup. |

### 5.5 Wire contracts

Commands are validated in `sidecar/src/bridgeCommandValidation.ts` and carry
`requestId`. Replays within a run return the first reply; effects are deduped
by the ledger.

| Command | Reply |
| --- | --- |
| `bot.open` | `bot.snapshot`; creates the Bot on first call (4.12) |
| `bot.snapshot` | `bot.snapshot` (below) |
| `bot.home.read { before? }` | `bot.home.page { messages, nextCursor }` across segments, with dividers |
| `bot.home.send { text, task? }`, with `task` the suggested task it hands over | `bot.home.queued { messageId }`; later the message's delivery state in a batch. An attached file travels as an `@path` mention. One that begins with a teammate's `@name` goes to that teammate |
| `bot.home.withdraw { messageId }` | `bot.result`; only while Home has not been given the message |
| `bot.home.stop` | `bot.result` |
| `bot.home.react { messageId, reaction or null }` | `bot.result`; only on a message Bot wrote |
| `bot.proposal.answer { messageId, answer }` | `bot.result`; `setUp`, `stop`, `notNow` or `undo` on a teammate proposal card |
| `bot.home.updateSettings { expectedGeneration, expectedRevision, changes, interrupt? }` | `bot.home.settings { requestId, fields, confirmed }`, then field settles in batches |
| `bot.activity.list { status? }` | `bot.activity.rows { seq, rows }`, every row, no pagination in the beta |
| `bot.activity.read { commitmentId }` | `bot.activity.detail { seq, … }` |
| `bot.files.list` | `bot.files.rows { seq, rows }` |
| `bot.files.open { ref }` | `bot.files.opened { ref, availability, path?, root?, changedSince? }`; `root` is the workspace folder a workspace file is in |
| `bot.profile.update { expectedRevision, name?, personality?, appearance?, reset? }` | `bot.result` |
| `bot.instructions.update { expectedRevision, text }` | `bot.result`; a conflict returns the current text and revision |
| `bot.memory.update { expectedRevision, items: [{ id?, text }] }` | `bot.result`; replaces the whole list |
| `bot.reminder.cancel { reminderId }` | `bot.result` |
| `bot.delegation.update`, `bot.rules.update` (each with `expectedRevision`) | `bot.result` |
| `bot.pause`, `bot.resume` | `bot.result` |
| `bot.restart` | `bot.result`; Home goes on in a fresh session from its checkpoint, whatever the old one was at. Children keep working. Refused while Home moves to other settings, unless a new model still waits for the running turn: the fresh session then opens on it |
| `bot.commitment.cancel`, `.pause`, `.resume`, `.steer { text }` with `{ commitmentId, revision }` | `bot.result` |
| `bot.chat.read { chat, before? }` | `bot.chat.page { chat, rows, nextCursor? }`: transcript rows of any chat Bot ever had, open or closed |
| `bot.chat.updateSettings { expectedRevision, chat, epoch, changes }` | `bot.chat.settings { chat, fields, settingsRevision }`; the same checks as `chat_update_settings` |
| `bot.chat.stop { chat, epoch }` | `bot.result`; a user stop that Bot never resumes |
| `bot.decision.settle { decisionId, revision, choice: 'approve' or 'always' or 'deny' or 'later' or an option }` | `bot.decision.settled { seq, decision }` |

`bot.result` is `{ ok: true, seq } | { ok: false, code, message, current? }`.
A stale `revision` or `epoch` returns `current` and changes nothing.

**Snapshot.** `botId`, `seq`, profile with revision and instruction limit,
memory with its revision, reminders Home has not taken up (the next one first),
Home (generation, active segment, confirmed and pending settings, switching,
busy, queued messages, what it waits for), Customize options per harness and role
(whether it can take it and why not, effective scope, models with advertised efforts and
default, logins with their connection state and why one is not connected), delegation and rules with
revisions, quota line state per login and pool, decisions that await the user
with ids and revisions, and all Activity rows.

**Events.** One batch per store commit:
`{ type: 'bot.batch', botId, seq, events }`, with `seq` advancing by exactly
one per commit over the existing ordered bridge transport. `events` are
`changed` (snapshot fields), `activityChanged { row }`, `activityRemoved`,
`homeMessage`, `decisionChanged`, `filesChanged`. A client
buffers batches while a snapshot is in flight, then applies those with `seq`
above the snapshot's. A gap (`seq` not previous + 1) or a reconnect fetches a
new snapshot and refreshes any open detail.

**Live chats.** `{ type: 'bot.chat.live', chat, row?, streaming? }` carries what a
Bot chat does as it happens: each transcript row as it streams, and whether a turn
runs. Bot chats are in no ordinary list and their own session events reach no
window, so this is how Home's words stream and how an open child is watched.
These events have no `seq` and are stored nowhere. The newest page of a chat ends
with the message being written, and the rows sent before the page are in it, so a
client that may have missed some reads the chat again and shows that page instead.
A Droid page holds finished messages only.

**Activity row.** `{ commitmentId, revision, title, sourceMessageId, status,
preview, criteria, blocker?, changedAt, working?, actions, outputs }`. `working` says that a
child is on it now. Only `verified` maps to Completed. `actions` are
`{ command, commitmentId, revision }` or, for a child, `{ command, chat, epoch }`, valid at
this revision.

**Activity detail.** The row plus its goal and scope, criteria with evidence
state (verified, stale, missing) and the bound fact, the timeline, children with
harness, model, effort, autonomy, a change that waits, role and status, PRs with
head, state (`unknown` once Bot stopped following one) and CI, the decisions that
await the user, and the source message.

**Files row.** `{ ref, type, title, commitmentId, chat?, createdAt,
availability }`. Only outputs Bot recorded on a commitment. Open
checks: the output is recorded; a Library ref reads that exact version; a
workspace ref is inside a workspace still in the delegation grant (else
`revoked`) and exists (else `missing`), and `changedSince` is set when its
content hash differs from the one recorded.

### 5.6 Tool contracts

- **Stable references.** Commitments `c_…`, children by `appSessionId`,
  decisions `d_…`, questions by `requestId`. Titles are never targets.
- **Typed inputs, small outputs.** Zod objects with enums; short JSON results
  with `next` when there is an obvious next step. `chat_read` returns at most
  the last reply's final 4,000 characters, the open question word for word
  and the settings.
- **Receipts** use the vocabulary in 4.6, with a stable id.
- **Refusals teach** in one sentence with the rule and the fix.

| Tool | Input | Result |
| --- | --- | --- |
| `item_save` | `{ id?, title, goal, scope, asked?, criteria: [{ text, evidence: 'ci' or 'pr' or 'review' or 'artifact' or 'answer' }], expectedRevision? }` | `{ id, revision, status }`; removing a frozen criterion opens a decision; `asked` quotes the user's message a new one answers, when several came |
| `item_list` | `{ status?, since? }` | rows, each with its Library outputs, and `cursor` |
| `item_finish` | `{ id, revision, claims: [{ criterionId, evidenceId? or seen? }] }`, first with no claims | `verified`, `ready` with the claims to send back, or `unverified` with what blocks, what is missing or stale, and the evidence there is (4.8) |
| `item_cancel` | `{ id, revision }`, in a turn that answers the user | `{ status: 'cancelled' }`; its children stop and its questions close |
| `chat_start` | `{ commitmentId, title?, brief, doneWhen, workspace, from?, continue?, alongside?, kind, depth, autonomy?, route: candidate or 'auto' }`; `from` takes a branch, `origin/<branch>` or a pull request | `{ chat, harness, login, model, effort, role, branch?, startsAt, delivery, note? }`, or a refusal with the fresh ranking |
| `chat_list` | `{ commitmentId? }` | owned chats with status |
| `chat_read` | `{ chat }` | state, open question, decisions that wait for the user, last report, its newest steps and how each went, reply tail, settings with `settingsRevision`, PR, and what Git says of its checkout now: head, commits, uncommitted files |
| `chat_message` | `{ chat, text, questionId?, when?: 'next-step' or 'after-turn' or 'now' }` | `{ deliveryId, state }`; with `questionId`, `answered` or `stale` |
| `chat_update_settings` | `{ chat, expectedRevision, model?, effort?, autonomy? }` | the settings, the new `settingsRevision`, and per field `applied`, `pending` (before its next message) or `rejected` with a reason; autonomy moves either way, up to what the user set |
| `chat_stop` | `{ chat }` | `{ stopped: true, epoch }` |
| `route` | `{ commitmentId, kind, depth, prefer? }` | candidates and skipped logins (4.9) |
| `models` | `{ login, search? }` | `{ models, more? }`, each model with its efforts and which is the default |
| `pr_status` | `{ pr }` | head, required checks at that head, review decision, unresolved threads, mergeable, GitHub's merge state, owner chat |
| `pr_merge` | `{ commitmentId, pr }` | the result of the merge, or the `decisionId` of the user's card into the default branch (4.4); refused until the pull request is ready |
| `watch_set` | `{ watchId?, commitmentId?, kind: 'pr' or 'time' or 'chat', pr?, chat?, at?, repeat?: 'daily' or 'weekdays' or 'weekly' or minutes, until?, reason }`; a PR needs its commitment, a watch for a commitment ends with it, and `watchId` changes a `time` watch in place | `{ watchId, at?, repeat?, until? }` or a binding refusal (4.11) |
| `watch_cancel` | `{ watchId }` | `{ cancelled: true }` |
| `watch_chats` | `{ follow: 'all' or 'watched' }` | the same; whether Home hears of every chat of the user's (4.14) |
| `project_read` | `{ projectId? }` | every Project in short, or one with its tasks, workers, plan, what waits for the user and the lead's last words |
| `project_start` | `{ name, goal, folder, lead: { harness, model? } }` | `{ projectId }`; the folder follows the rule for a child's (4.3), the harness what the user lets Bot use |
| `project_send` | `{ projectId, text, waitingId? }` | `sent` to the lead, or `answered` when it settles a question or a failure; an approval is refused |
| `project_update` | `{ projectId, name?, lead?, archived? }` | the Project in short |
| `session_start` | `{ title, prompt, userSaid?, login, model?, effort?, folder?, autonomy?: up to 'medium' }` | `{ sessionId }` of a normal chat in the user's sidebar, without a folder when none is named |
| `design_start` | `{ title, brief, harness, model?, effort?, canvas?, folder? }` | `{ sessionId }` of a Design session in the user's sidebar, on a new canvas or the one named |
| `ask_user` | `{ items: [{ commitmentId, question, options, recommendation }] }` | `{ decisionIds }`; answers arrive as typed inbox items |
| `close_question` | `{ decisionId }` of an open `ask_user` question or `pr_merge` card | `{ state: 'closed' }`; it proves no criterion, and whether a child the user stopped may be replaced stays theirs to say |
| `react` | `{ emoji }`, on the newest message the turn answers | `{ reacted }`; refused in a turn that answers no message |
| `memory_save`, `memory_forget`, `memory_list` | `{ text, id? }`, `{ id }`, nothing | `{ id }`; refused when the memory is full |

Child tools: `report { status: 'working' or 'done' or 'blocked' or
'needs-input', summary, head?, artifacts?, next, wake? }` (claims, shown in the
timeline; `wake` brings progress to Home, as when it asked) and `ask { question, options? }` (answered by Bot). A reader also has `changes_read { path? }`: the files changed by the
work it was given, or the patch of one, since not every harness gives it Git. A
writer also has (4.3):

| Tool | Input | Result |
| --- | --- | --- |
| `pr_reply` | `{ threadId, body, resolve? }` | `{ pr }`; a review thread of its own pull request only |
| `teammate_ask` | `{ teammate, text }` | `{ teammate, state, next }`; asks a saved teammate and routes its answer back to this writer |

**What a child starts from.** Outside Git, the folder as it is. In a repository, its worktree starts at the newest commit of the
branch the granted folder is on: origin's copy when that only adds to the local
one, else the local one. `from` names another branch or a pull request instead, so
a reviewer sees the work it reviews. DROIDEX fetches first, never moves the user's
checkout, and says in the brief and the result what the child started from. The
user's uncommitted edits are never in it.

### 5.7 Polling and signal

| Source | Mechanism | Cadence |
| --- | --- | --- |
| Children | Session events (turn ended, question, permission, failure, limit). | event |
| Pull requests | `PrWatchService` only: one request for every watched PR, a full read of one that changed. | every minute while checks run or news waits, else every three |
| Quota resets, stalls, `time` watches | `botTimers`: one timer at the earliest deadline in the store. | deadline |

**Done and ready are one piece of news** (`homeNews.ts`). A child can be done before its checks
are, or after them. The first of the two waits in the inbox for the other, so Home wakes once
and hears where the pull request stands along with the report. While checks run, or something
on the pull request is still to go to the writer (`moves` on its watch), neither counts as
final, and a fix or message sent after `done` makes that report count no more. Trouble with
the pull request, a wait Home was already told of, and everything else are heard at once.

**PR signals to Bot:** ready to merge, or green and what holds it back, merged or closed,
the fix could not be handed over or its turn failed, no room on the writer's
login, the PR cannot be read, or the same check failed at a new head after the
child attempted that fix (a plateau). Home hears each once per head, and again
after a fix the writer took. CI failures, review comments and conflicts go to
the owning child, each once by its own key, which a rerun changes and an edited
comment does not. The prompt names commenters who cannot push to the repository,
and the child asks Bot before it acts on their words.

**Nothing stops unheard.** A child owes a word for each brief, message and fix it
was handed. One that ends its turn without it, with none of its own agents still at
work, gives Home one item, and so does one that DROIDEX quit under. `working` is
progress, not the word it owes, and does not wake Home unless the child says so. An open commitment that nothing will wake Home for
gets one item after 15 minutes with no child at work, also when it waits on the user, after an hour with a child or a followed chat that said nothing, and after
three hours with a pull request on which nothing changed. Each further look at the same wait
comes after twice as long, five at most, until there is some news of it. If a child still
waits for Bot's answer, the item names that child instead. A time watch on the commitment
stands in for this while a child works, since Home chose when to look, and while nothing is under way.
It does not hide a card that waits for the user or a child that stopped. A child whose chat
goes quiet while it owes a word, as after a Stop in its own chat, is looked at two minutes
later (`childRest.ts`).

A child whose turn runs on while no step and no word comes from it for 15 minutes, as when a
command hangs, reaches Home once (`childQuiet.ts`). Minutes the computer slept do not count.
A message sent `now` and `chat_stop` wait 10 seconds for the harness to take the Stop, and
then close the chat, which ends its process.

Everything stands still while the computer sleeps. So the desktop app keeps it from falling
asleep on its own while Home or a child works, and for half an hour after (`keepAwake.ts`,
`electron/keepAwake.cjs`). The screen still turns off, and a closed lid still puts a laptop
to sleep.

**No child waits for CI.** DROIDEX watches a writer's pull request and wakes the
writer, so a command that watches checks is refused without asking the user.

**Home knows what is open.** Its conversation spans days and its harness compacts
it. So a turn starts with its open commitments and what moves each one, whenever
that changed since the turn before (`openWork` in `homeCheckpoint.ts`). In its first
conversation it is also told that it has just met the user and what to find out.

**An update that needs nothing is met with silence.** Home answers it with
`NO_MESSAGE` alone (`BOT_QUIET_REPLY`), and DROIDEX saves nothing.

**An answer waits for the question's turn.** A child that used `ask` is still ending
its turn when Bot answers, so the answer waits up to 30 seconds for it.

**One digest per wake.** Items coalesce while Home is busy or within half a
second, grouped by commitment:

```text
From DROIDEX, not the user. 3 updates.
c_1 Fix the auth test: chat_a reported done at 4f2c1e0; required checks green at 4f2c1e0 (6/6). Next: verify and finish.
c_2 Review PR 904: chat_b asks q_7 "Treat the token refresh race as in scope?" (options: yes, no).
c_3 Draft release notes: the user approved d_2.
```

Superseded reports collapse to the latest. Questions and decisions are never
collapsed or dropped. An item that changes nothing Bot can act on settles
without a turn.

## 6. Risks

| Risk | Mitigation |
| --- | --- |
| A Bot role causes an effect it should not | Per-role scope the launch seam enforces (4.3). A writer's every step is decided by DROIDEX, and what it cannot sort goes to the user. A command is read, not confined, once it leaves Codex's sandbox and on every other harness. |
| Approval acted on after Stop or revoke | Epoch bump expires grants; grants rechecked at consumption (4.4). |
| Duplicate child, delivery or artifact after a crash | Intent before effect; delivery and artifact ids reconciled by id, never by text (4.6). |
| Bot writes over a user's Library artifact | Destination checked in `saveArtifact` after resolution (4.6). |
| Home replacement loses state | Nothing cancelled before commit; failed candidate closed, old Home untouched (4.12). |
| Quota overrun | Turns a reading cannot show yet count against it, per login; restart does not replenish (4.10). |
| False green | Required checks at head; empty rollup and failed read are not green (4.8). |
| Codex frozen tools | Full declarations before any start; hash on the summary (4.12). |
| Bot threads reached by ordinary paths | One `isOwnedSession` predicate at every entry point in 4.2, including the renderer list. |
| Lost UI events | One batch per commit with consecutive `seq`; snapshot buffering (5.5). |

## 7. Implementation slices

Each slice is one reviewable PR with one owner. A file has one owner at a
time; where two slices touch one file, the later depends on the earlier.
Every slice runs `npm run typecheck`, `npm run sidecar:typecheck`,
`npm run lint`, its focused tests, and `npm run docs:check` when docs change.
Nobody touches `sidecar/regression/`. Each PR gets the GPT-6.2 Sol review
`CLAUDE.md` requires.

Abbreviations: P/ is packages/protocol/src, S/ is sidecar/src, B/ is
sidecar/src/bot (new).

### 7.1 Slices

| # | Slice | Files | After | Done when |
| --- | --- | --- | --- | --- |
| S1 | Contracts | P/bot.ts, P/wire/bot.ts (new); `packages/protocol/src/sessions.ts`, `packages/protocol/src/transcript.ts`, `packages/protocol/src/wire/bridge.ts`, `packages/protocol/src/commands.ts`, `packages/protocol/src/events.ts`, `packages/protocol/src/index.ts`, `packages/protocol/src/wire.ts` | none | Both typechecks pass; a summary with the Bot starter and `botTools`, every `bot.*` command and a `bot.batch` parse through the real codecs; every consumer of `SessionPurpose` and `startedBy` handles the new members. |
| S2 | Store and BotService | B/botStore.ts, B/BotService.ts | S1 | Serialized commits publish one batch with consecutive `seq`; revisions; effect ledger with `actionId` and fingerprint; typed decision records; admission rule as a pure function. |
| S3 | Owned-session boundary | `sidecar/src/SessionManager.ts` (predicate, generic command guards), `sidecar/src/sidebar/SidebarSessions.ts`, `sidecar/src/sidebar/reportBack.ts`, `sidecar/src/sidebar/needsYou.ts`, `sidecar/src/sidebar/spawnedChats.ts`, `sidecar/src/sidebar/chatOrganization.ts`, `sidecar/src/pullRequests/prWatchTools.ts`, `sidecar/src/index.ts` (PR folder and delivery refusal), `src/lib/listedChats.ts` | S1 | A Bot summary, a restored one and a reserved id are absent from `isListedChat` and ordinary tools; `approval.respond`, `session.send`, `session.updateSettings`, `chats.organize` and PR watch/delivery on them are refused. |
| S4 | Role boundaries and manifests | `sidecar/src/SessionInteractions.ts` (`isGatedAgent`, escalation allow-list), `sidecar/src/providers/claude/claudeOptions.ts`, `sidecar/src/providers/codex/codexApprovals.ts`, `sidecar/src/providers/codex/codexSession.ts`, `sidecar/src/projects/projectMcpPolicy.ts`, B/botMcpServer.ts (every role's full declarations, hash, stub handlers) | S2, S3 | Section 4.3 acceptance on the real Claude Code and Codex adapters, including after resume; declaration hash recorded and a mismatch refused. |
| S5 | Admission and delivery receipts | `sidecar/src/providers/harnessLimits.ts` (`observedAt`), B/BotService.ts (admit wiring), `sidecar/src/sessionAutomationDelivery.ts`, `sidecar/src/SessionTimeline.ts`, `sidecar/src/SessionLifecycle.ts` (`deliveryId`) | S4 | One admission per fresh sample per login survives restart; `deliveryId` is on the row before the runtime gets the prompt; two identical texts reconcile separately. |
| S6 | Home session, intake and inbox | `sidecar/src/SessionManager.ts` (`startLocalMcpServers`, resume hook), `sidecar/src/SessionLifecycle.ts` (resume consult), `sidecar/src/sessionGuidance.ts`, `sidecar/src/index.ts` (BotService start and stop, flag), B/botGuidance.ts, B/botInbox.ts, B/botTimers.ts, B/BotRuntime.ts, B/botTools.ts (`item_*`) | S5 | `bot.open` creates Home on the default harness; user messages stored then delivered first; `unknown` reconciled by id; non-active segments do not resume. |
| S7 | Scoped Library save | `sidecar/src/library/LibraryService.ts` (destination check after resolution), B/childTools.ts (`artifact_save`) | S4 | Authorized new save reads back at its id and version; a foreign destination chosen by id or by source path is refused; a crash after the save settles one version on restart. |
| S8 | Child launch | B/childLaunch.ts, B/childTools.ts, `sidecar/src/projects/sessions.ts`, `sidecar/src/projects/threadWorkspace.ts` (exact branch and path), `sidecar/src/SessionManager.ts`, `sidecar/src/SessionLifecycle.ts`, B/BotRuntime.ts, B/botTools.ts (`chat_*`) | S6 | Launch intent before effects; crash at each step adopts or relaunches exactly one child; read-only and writer children start with their scopes; one writer per branch. |
| S9 | Decisions and questions | B/decisions.ts, `sidecar/src/SessionInteractions.ts` (Bot routing, grant consumption), `sidecar/src/SessionTimeline.ts` (`answeredBy`), B/BotRuntime.ts, B/botTools.ts (`ask_user`, `questionId`) | S7, S8 | Settle is intent first; crash in `settling` recovers; stale approval issues a grant the re-ask uses once; Stop before consumption expires it; Bot's answer never settles a permission. |
| S10 | Router | B/botRouter.ts, B/botTools.ts (`route`) | S9 | Pins, depth to effort, Droid pools; stale candidate refused at admission. |
| S11 | Additional harness adapters | the adapter file for each of Droid, OpenCode, Devin, B/botRoles.ts (matrix rows) | S10 | Per harness and role, 4.3 acceptance on the real adapter; only then is its row enabled. |
| S12 | PR signals and watches | `sidecar/src/pullRequests/PrWatchService.ts`, `sidecar/src/pullRequests/requiredChecks.ts`, B/watches.ts, B/watchedPrs.ts, B/prWatchRecord.ts, B/BotRuntime.ts, B/botTimers.ts, B/botTools.ts (`pr_status`, `watch_*`) | S10 | Watch binding checked at set, dispatch and stop; one slot per chat; typed signals deduped by source revision; paused delivery kept and sent on resume. |
| S13 | Evidence and finish | B/evidence.ts, B/botTools.ts (`item_finish`) | S12 | Each kind in 4.8 read from its owner; a new head stales evidence; a never-run required check is not green; frozen criteria enforced. |
| S14 | Home settings and replacement | B/homeSwitch.ts, B/BotRuntime.ts (turn gate, segment activation), `sidecar/src/SessionModelSettings.ts` (field acks for the active segment) | S12 | Field-level settle with effort reset; failed candidate leaves old Home, its questions and queued input intact; commit rechecks revision and grant; late results refused. |
| S15 | Activity and Files views | B/views.ts | S13, S14 | Rows with criteria and exact action targets; detail; Files open with revoked, missing and changed. |
| S16 | Bridge | B/bridge.ts, `sidecar/src/bridgeCommandValidation.ts`, `sidecar/src/index.ts` (command routing) | S15 | Every command in 5.5 over the production route; a multi-change commit arrives as one batch; a real round trip with reconnect across a commit. |
| S17 | Renderer client | src/features/bot/client.ts | S16 | Validated snapshot and batches; buffer during snapshot; gap or reconnect refetches; stale action returns `current`. No UI. |
| S18 | Real-harness verification | isolated profile, scratch repository | S17, and S11 per extra harness | Section 8. |

**Order.** S1; then S2 and S3 in parallel (no shared files); S4; S5; S6;
then S7 and S8 in parallel (Library files only versus launch files); S9;
S10; then S11 and S12 in parallel (`botRouter.ts` only versus PR files);
then S13 and S14 in parallel (`evidence.ts` and `botTools.ts` versus
`homeSwitch.ts`, `BotRuntime.ts` and settings); S15; S16; S17; S18. Shared
files and their owners in order: `botTools.ts` S6 → S8 → S9 → S10 → S12 →
S13; `BotRuntime.ts` S6 → S8 → S9 → S12 → S14; `SessionLifecycle.ts` S5 →
S6 → S8; `SessionManager.ts` S3 → S6 → S8; `SessionInteractions.ts` S4 → S9;
`index.ts` S3 → S6 → S12 → S16; `botRouter.ts` S10 → S11.

**Mapping to the Project's tasks.** "Build Bot runtime, persistence and
continuity": S1 to S7 and S14. "Build autonomous orchestration and routing":
S8 to S13. "Build Activity, Files and Customize contracts": S15 to S17.
"Verify Bot end-to-end on real harnesses": S18.

### 7.2 Tests worth writing

Tests sit at the owner's boundary and prove an invariant, not a setting. No
snapshot tests of prompt text, no mocks calling mocks.

| Slice | Test | Guards |
| --- | --- | --- |
| S1 | A real summary with the Bot starter, every command and a batch round-trip through the codecs | contract |
| S2 | An interrupted write leaves the previous document readable; an unknown version is refused | crash safety |
| S2 | Same `actionId` and input returns the first result; same `actionId` with altered input is refused; both survive restart | effect identity |
| S3 | Bot, restored Bot and reserved ids are absent from `isListedChat` and ordinary tools; generic commands on them are refused | ownership boundary |
| S4 | Per adapter and role: review write refused, Home shell refused, writer `gh pr merge` held for a decision, user MCP servers absent; same after resume | capability boundary |
| S5 | Simultaneous starts on one login admit one; a reread or restart admits none; Standard over line keeps Core eligible | admission |
| S5 | Two identical-text deliveries, one lost: only the lost one is resent | receipt identity |
| S6 | A user message queued behind background items is delivered first | intake priority |
| S7 | Save by source path matching a user's artifact is refused; crash after save settles one version | Library destination |
| S8 | A crash after the launch intent, after the worktree and after create gives exactly one child at the exact branch | launch intent |
| S9 | After restart, an approved stale decision lets the re-asked command run once; Stop before re-ask expires it | approval recovery |
| S9 | Bot's answer settles no permission and its row carries `answeredBy` | consent boundary |
| S12 | A failing check reaches the owner child only; a new comment at the same head is one new signal | signal routing |
| S12 | An empty rollup, a missing required check and a failed read are not green | false green |
| S13 | Evidence goes stale after a new head; weakening a frozen criterion opens a decision | completion binding |
| S13 | A job an agent worked on is refused Bot's own word and closes on what the agent saved | proof |
| S12 | Done and ready reach Home in one turn, whichever comes first | one piece of news |
| S5 | Two agents asked for at once on one job start one | one owner |
| S14 | A failed candidate keeps old Home's open question and queued input; a late result from a replaced segment is refused | replacement |
| S16 | A commit with three changes crosses a reconnect: the client sees one batch or a snapshot, never a partial | reconnect |

Timers are tested with a fake clock, including zero model calls while idle.
Existing Projects, ReportBack and Needs You tests stay unchanged except where
a slice names the assertion it changes.

## 8. Real-harness verification

Isolated profile (seeded `HOME`, isolated `DROIDEX_USER_DATA_DIR`, ports
4100 to 4109), a scratch GitHub repository the user owns with one required
check, authorized model accounts, and a bridge script before any UI exists.
Every model prompt goes to the cheapest eligible model unless the step tests
routing.

1. `bot.open` with no setup: Home is **Bot** on the default harness.
2. The three-outcome request against the scratch repo: fix the failing auth
   test (writer child on any harness), review an open PR (read-only child on
   Claude Code, review saved to the Library), and draft release notes and
   publish them as a draft GitHub release (read-only child for the draft;
   Home publishes it by itself). Three commitments, three
   children on two harnesses, started concurrently.
3. A child asks through `ask` and through its native question tool; Bot
   answers both; both rows carry `answeredBy`; no approval was settled.
4. The draft release needs no answer. The fix child's attempt to merge its own PR
   puts up a card. Restart with it pending: it is `stale`. Deny the one it puts
   up again, and the merge never runs.
5. The writer child's attempt to version a Library artifact the user made is
   refused without a prompt; its new artifact is saved under the standing
   grant and reads back at its version.
6. Push a fix with the required check failing, then a review comment. The
   owning child fixes both; CI evidence is bound to the new head.
7. One final Home message links the fix PR, the review and the draft release
   at their versions. Nothing merged or deployed; the only publish is the
   draft release.
8. Sibling scenario (separate run): deny a merge the outcome needs. That commitment
   ends `needs-user` with the reason; the other two verify.
9. Rename to Scout and set a personality in Customize while children run;
   restart; replace Home Codex → Claude Code and back, once with a forced
   candidate failure. Same `botId`, commitments, children, decisions; the
   failed attempt leaves Home and queued messages intact.
10. Change Reasoning during a live Home turn: applied next turn; an
    unsupported effort refused; no child changed.
11. Lower the quota line below current use: one notice, no new dispatch,
    reports recorded, a user message to Home still delivered; raising it
    resumes dispatch.
12. Kill the sidecar after a launch intent, after a delivery, after a Library
    save and after a PR creation: no duplicates.
13. Activity, Files and Customize through the bridge: three stable rows, an
    actionable blocker, a verified row, versioned files, an Instructions
    conflict, reconnect across a commit.
14. Ordinary chats and a Project behave as before (`npm run test:ci`, the
    Projects tests, one live Project task).

Record per harness and role what ran live, what only ran in tests, and what
is unsupported.

## 9. Review findings and what changed

### 9.1 Revision 2 re-review

| Finding | Checked in code | Change |
| --- | --- | --- |
| P0 Role containment; predicate missed Home | Yes: worker-only checks at `SessionInteractions.ts` 199, 318, 386, 568; Claude loads user settings and restricts only lead and rescue (`claudeOptions.ts` 62 to 72); Codex `medium` is `workspace-write` with `on-request` | Per-role scopes on the existing `rescue` seam, `strictMcpConfig` and `outsideServersOff` for every role; every writer step decided by DROIDEX; escalation allow-list; `isGatedAgent` covers Home; acceptance per role before start (4.3, S4) |
| P0 Library destination | Yes: `saveArtifact` resolves by id, design link or source path (728 to 746) | Destination check in `LibraryService` after resolution; preallocated id; restart readback (4.6, S7) |
| P1 Durable decisions and receipts | Yes: `respondToApproval` settles the callback only (498); `deliverScheduledMessage` takes text (22); `createThreadWorkspace` picks branch late (38 to 63) | Typed decision kinds with revision and settlement intent; grant eligibility; `actionId` apart from fingerprint; one receipt vocabulary; `deliveryId` on the row; exact worktree target (4.4, 4.6) |
| P1 Generic paths and renderer list | Yes: `src/lib/listedChats.ts` line 7; generic commands in the `SessionManager.ts` table; PR delivery in `index.ts` 198 to 237 | Entry-point table in 4.2, all in S3 |
| P1 Stale grants after Stop | Yes: grant eligibility not stated | Epoch bump on Stop, cancel, revoke, user pause; recheck at consumption (4.4) |
| P1 Destructive pre-commit fence | Yes: Revision 2 cancelled requests before prepare | Nothing cancelled before commit; Home has no native effect requests by scope; questions go stale at commit (4.12) |
| P1 Codex manifest changes | Yes: declarations only on `thread/start` (`codexSession.ts` 302 to 312) | Full declarations for every role in S4 before any start; hash on the summary (4.12) |
| P1 Text-only receipt recovery | Yes | Reconcile by `deliveryId`, never text (4.6) |
| P1 PR and completion proof | Yes: `viewPr` reads the rollup only (158) | Required checks from `gh pr checks --required`; watch binding; frozen criteria; child claims are not evidence; a local check is only its saved output (4.8, 4.11) |
| P1 Quota samples and pools | Yes: `HarnessLimits` rows drop observation time; meters carry `updatedAt` | Pool-applicable windows; turns a reading cannot show count against it, persisted; user Home message exception; admission before unattended turns (4.10, S5) |
| P1 Same-seq reconnect gaps and moving pages | Yes | One batch per commit with consecutive `seq`; snapshot buffering; no pagination for Activity and Files in the beta; exact action targets; Files open checks (5.5) |
| P2 Tool semantics | Agreed | Typed `user-choice`, `questionId` targeting, one receipt vocabulary |
| P2 Wakes | Agreed | `botTimers` recomputed from the store; dedupe by source revision and epoch (5.7) |
| P2 Price versus fit | Yes: no strongest or lightest flag | Depth maps to effort on the default model; per-depth model only by user setting (4.9) |
| Schedule | Agreed | Router before adapters on `botRouter.ts`; BotRuntime and settings in Home replacement; `listedChats.ts` and generic commands in the boundary slice; Library mutation owner; scheduler owner; reconnect test in Bridge; admission and receipts before any unattended turn; per-file owner order (7.1) |
| Release fixture | Agreed | Publish gate required by an outcome; separate denied merge; Library grant plus refused foreign version; sibling partial denial kept (8) |

### 9.2 Revision 1 review

Revision 2 answered the first review (Library: "DROIDEX Bot architecture
review and complete slice schedule") by dropping `verify_run`, the shared gate
rule extraction, Needs You and `SpawnedChats` for Bot, price tiers and the
archive file, and by adding typed decisions, the intent ledger and the
reordered slices. Revision 3 keeps those decisions except where 9.1 replaces
them.
