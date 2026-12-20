# DROIDEX Bot: architecture blueprint and implementation plan

Status: design, not yet built. Revision 2, written against `origin/main` at
`48a95606d` (Release DROIDEX v1.7.17). Revision 2 answers the architecture
review (Library: "DROIDEX Bot architecture review and complete slice
schedule"); section 9 maps each finding to the change it caused. The product
specification is the Library document "DROIDEX beta: one autonomous bot"
(`plan.md`); this file keeps its direction, records where the code says
otherwise, and cuts what the beta does not need.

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
| Gates | Merge to default branch, deploy, publish, act outside the authorized repository: only an authenticated user decision tied to request IDs, or a current user-written standing rule. Classified by effect, enforced before the effect, bundled in one Home message. |
| Hooks and wakes | Reuse sidecar lifecycle hooks. Node compares PR, CI, source and timer revisions; models are woken only for actionable change. No fixed caps on wakes, turns, children, PRs or retries; a user quota line replaces them. |
| Budget | Stop starting new work at a user-set share of each quota window across Home and children. Pause new dispatch once, notify once, keep recording, recheck at reset. |
| Commitments | Waiting, ready, running, verified complete, needs user, paused, failed, cancelled. Completion only through `item_finish` with evidence the sidecar can retrieve. |
| Recovery | Persist intent before effects; key by commitment, trigger revision and intended output; inspect before retrying; pause on ambiguity. |
| Activity | One row per user-visible commitment, sorted by last meaningful change; `bot.activity.list` / `bot.activity.read`; `bot.activityChanged` over the ordered stream. |
| Files | Outputs Bot made for the user, as Library and workspace references with version and originating commitment. |
| Customize | Character (name, appearance reference, personality), Instructions (user-authored, length-limited, revisioned), Harness & Model with independent Reasoning (Home only), capabilities read from their owners. `bot.home.updateSettings` with expected generation and revision. |
| Release test | "Fix the auth test, review PR 904, draft release notes": three parallel children, bot-answered questions, one bundled approval surviving restart, CI failure and review handled in the responsible child, one final message, nothing merged or published. |

Prompts: a stable Home role prompt and a scoped child prompt, assembled in
four layers (role and tools; user-controlled profile and instructions with
revisions; factual continuity; the current input, with user messages kept
apart from typed background events). Revisions delivered per live runtime;
renames replace, never append.

## 2. Git state

```text
branch        thread/project-52df726f-t1-w1 (revision 1 at e2a70b9b9)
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
| `ProjectSessions.create`, `ChatLaunch` | `sidecar/src/projects/sessions.ts` | **Extend.** Bot children launch through it with an explicit `appSessionId` and the Bot role, recorded on the summary before the first turn. Today it hardcodes purpose and mode and carries the role only for Projects (`launch`, around line 173). |
| `classifyApproval`, `worktreeGateContext`, `requestsSandboxAccess` | `sidecar/src/projects/gateApproval.ts` | **Reuse as is.** This is classification only. Interception (`SessionInteractions`) and settlement (`ProjectRuntime.routePermission`) are separate policies with separate owners; revision 1's "extract one rule" conflated them and is dropped. |
| `classifyGatePrompt`, `GateKind` | `sidecar/src/projects/gateNet.ts` | **Reuse.** |
| `ProjectCommandGrant`, `consumeCommandGrant` | `sidecar/src/projects/types.ts`, `sidecar/src/projects/ProjectService.ts` | **Pattern.** An approval whose native callback died becomes an exact, expiring, one-shot grant for that command in that worktree for that assignment; the re-asked command consumes it. Bot keeps its own grants in its store. |
| `rankHarnesses`, `classifyModelCost` | `sidecar/src/projects/routing.ts` | **Not used for ranking.** Bot reuses the facts it reads (catalog, `HarnessLimits`) but not the price-led ranking; see 4.9. |
| `createThreadWorkspace`, `removeThreadWorkspace` | `sidecar/src/projects/threadWorkspace.ts` | **Reuse** for isolated child worktrees at a path Bot records before creating it. |
| port ranges | `sidecar/src/projects/portRanges.ts` | **Reuse.** |
| harness failure parsing | `sidecar/src/projects/harnessFailures.ts` | **Reuse** the parsing (limit, sign-out, reset time). Move offers are not used: Bot never moves a child. |
| `ProjectWakeQueue` | `sidecar/src/projects/ProjectWakeQueue.ts` | **Pattern** for claim, deliver, settle and one timer. Not its receipt rule: it settles an `unknown` receipt as consumed (around line 247); Bot reconciles it instead (4.6). |
| `setLead`, `stopReplacedLead`, `leadGeneration` | `sidecar/src/projects/ProjectRuntime.ts` | **Pattern** for Home replacement. |
| `report`, `ask`, `request_gate` | `sidecar/src/projects/workerTools.ts` | **Pattern** for the child manifest. |
| `projectToolSet`, `projectToolRole` | `sidecar/src/projects/projectSessionTools.ts` | **Pattern.** A versioned tool set recorded on the summary, checked on resume; Bot gets `botTools` beside `projectTools`. |
| request replay map | `sidecar/src/projects/bridge.ts` | **Pattern for bridge commands only.** It is process-local (128 entries, lines 91 to 113), so it cannot dedupe effects across restarts; Bot's effect ledger (4.6) does that. |
| `ProjectService`, `ProjectRuntime` as classes | `sidecar/src/projects/` | **Not reused.** Keyed by project, task and worker; caps, PLAN.md grammar and a lead that never works. Bot is not a Project. |

### Sessions

| Symbol | File | Verdict |
| --- | --- | --- |
| `SessionManager.whenSessionsKnown` | `sidecar/src/SessionManager.ts` | **Reuse** as the boot gate before reconciling Bot state. |
| `isProjectSession` | `sidecar/src/SessionManager.ts` | **Extend** into `isOwnedSession` (Project or Bot, including one still being bound). It is the one predicate that keeps sidebar tools, ReportBack, Needs You and `SpawnedChats` away from owned chats. |
| `startLocalMcpServers` | `sidecar/src/SessionManager.ts` | **Extend.** A session with `botTools` gets the Bot server for its role and not the ordinary session tools. |
| `SessionLifecycle` create, resume, send, steer, withdraw, interrupt, close | `sidecar/src/SessionLifecycle.ts` | **Reuse**, with the Codex tool-set check on resume (around line 1193) extended to `botTools`. |
| `session.updateSettings`, `SessionModelSettings` | `sidecar/src/SessionModelSettings.ts` | **Reuse** for in-place changes with field-level applied and failed acknowledgements. |
| `SessionInteractions` | `sidecar/src/SessionInteractions.ts` | **Extend.** Today only a Project worker gets gate review, Stop cancellation, grant consumption and once-only allows (lines 186 to 205, 319, 385, 568). Those checks become "a delegated child" (Project worker or Bot child) through one predicate, so Bot children get the same adapter-level enforcement. |
| `claudeAutoFixHook` | `sidecar/src/providers/claude/claudePermissions.ts` | **Reuse.** At `high` it asks exactly when `requiresApprovalReview` is true, so the predicate change above is what makes Claude Code enforce gates for Bot. |
| `codexAutonomy` | `sidecar/src/providers/codex/codexApprovals.ts` | **Reuse.** `medium` is `on-request` with a `workspace-write` sandbox and no network. |
| OpenCode permission policies | `sidecar/src/providers/opencode/opencodePermissionConfig.ts` | **Reuse.** The session policy asks for every non-read action. |
| Devin modes | `sidecar/src/providers/devin/devinSession.ts` | **Unproven for Bot** until an adapter test shows a gated command asks at the chosen mode. |
| `SessionPurpose`, `SessionSummary.startedBy` | `packages/protocol/src/sessions.ts`, `packages/protocol/src/wire/bridge.ts` | **Extend** with purpose `'bot'`, starter `{ by: 'bot', botId, commitmentId }` and `botTools`. The wire schema (lines 115 to 125) rejects the new starter today, so both change in one commit. |
| runtime retirement and adoption | `sidecar/src/sessionRuntimeRetirement.ts`, `sidecar/src/sessionAdoption.ts` | **Reuse.** Idle Home and children release processes; Bot state lives in its store. |
| `ChildSessions` | `sidecar/src/ChildSessions.ts` | **Not used**; see 4.2. |

### ReportBack, Needs You and sidebar delegation

| Symbol | File | Verdict |
| --- | --- | --- |
| `SpawnedChats.start` | `sidecar/src/sidebar/spawnedChats.ts` | **Not used for Bot.** It allocates the id late and keeps its capacity retry in memory (lines 70 to 124, 188 to 199). Bot reuses `chatSettings` and `ProjectSessions.create` behind its own durable launch intent. |
| `chatSettings`, `AUTONOMY_ORDER` | `sidecar/src/sidebar/chatSettings.ts` | **Reuse** to resolve harness, model, effort and folder against the live catalog. |
| `ReportBack` | `sidecar/src/sidebar/reportBack.ts` | **Not used for delivery** (starter-keyed inbox, wake limit). Its `turnEnded` observation point and `transcriptEnding` are reused for "ended without a report". |
| `NeedsYou` | `sidecar/src/sidebar/needsYou.ts` | **Not used for Bot.** It keys a request by parent chat, keeps one live request per source, holds callbacks in memory and redelivers restored rows as a user message (lines 83 to 249). Bot keeps typed decisions (4.4) and settles live requests through `SessionInteractions` directly. `parentOf` already ignores Bot starters, so nothing leaks into the sidebar list. |
| `SidebarSessions.read` | `sidecar/src/sidebar/SidebarSessions.ts` | **Reuse** its status and tail folding for `chat_read`. Its filters change to `isOwnedSession`. |
| `session_*` tools | `sidecar/src/sidebar/sidebarMcpTools.ts`, `sidecar/src/sessionsMcpServer.ts` | **Not given to Bot sessions.** |

### Library

| Symbol | File | Verdict |
| --- | --- | --- |
| `LibraryService.saveArtifact`, `readArtifact` | `sidecar/src/library/LibraryService.ts` | **Reuse.** Versioned, local. |
| `artifact_save`, `artifact_read` | `sidecar/src/library/libraryMcpServer.ts` | **Extend for Bot roles.** Today `artifact_save` checks source paths and versions any artifact id (lines 528 to 570). For a Bot session the server is served in a scoped mode: `artifact_read`, and `artifact_save` that creates a new artifact or versions one this Bot made, never a user's artifact; memory write tools are withheld. The saved `(artifactId, version)` is recorded against the commitment at save time. |
| memory header | `sidecar/src/library/memoryHeader.ts` | **Reuse** for the continuity layer's permitted notes. |

### Routing and limits

| Symbol | File | Verdict |
| --- | --- | --- |
| `HarnessLimits.read` | `sidecar/src/providers/harnessLimits.ts` | **Reuse** for facts. Readings are aggregated per account and cached for a minute (lines 119 to 124), so they are an admission input, not a hold. |
| `UsageLimitError`, `usageLimitDetails` | `sidecar/src/providers/usageLimit.ts` | **Reuse.** |
| model catalog, efforts | `sidecar/src/modelCatalog.ts`, `sidecar/src/providers/catalog.ts` | **Reuse** for the efforts a model advertises and its default. |

### PR automation

| Symbol | File | Verdict |
| --- | --- | --- |
| `PrAutoFixService` | `sidecar/src/pullRequests/PrAutoFixService.ts` | **Extend.** It already has one canonical owner per PR (`owner`, `claim`, lines 140 to 171), seen-item baselines, fast polling while checks are pending and an `unknown` receipt that pauses. Bot adds: a Bot-owned watch without `maxWakes`, a typed signal callback, and delivery through Bot admission. |
| `deliver` wiring | `sidecar/src/index.ts` | **Extend.** Lines 214 to 237 deliver a fix prompt to any chat outside Bot admission; a Bot child's delivery goes through `BotRuntime` instead. |
| `readPrSnapshot` | `sidecar/src/pullRequests/prSnapshot.ts` | **Extend.** An empty rollup reads as `passed` (lines 73 to 115); CI evidence needs "no checks" and "required check missing" told apart. |
| `prWatchTools` | `sidecar/src/pullRequests/prWatchTools.ts` | **Extend** with an owner check so an ordinary chat cannot set a watch on a Bot chat. |

## 4. Decisions, and where the specification is changed

### 4.1 Shape: one Bot owner over existing seams

`BotService` is the only writer of Bot state and owns its store; they ship
together. Every mutation runs through one serialized queue and publishes its
event only after the write commits. `BotRuntime` holds live orchestration
(observing sessions, delivery, Home replacement) and never writes the store
except through `BotService`. Bot is not a Project and no shared worker core
is extracted; the only shared change is the delegated-child predicate in
`SessionInteractions`, landed with its first Bot consumer.

### 4.2 Children are Bot-owned top-level threads

Native subagents (`ChildSessions`) run inside the parent's runtime and die
with it. Bot children run on any harness, own a worktree, a PR watch and
approvals, and outlive a Home replacement, so each is a top-level app session
(stable `appSessionId`) with `startedBy: { by: 'bot', botId, commitmentId }`
and `botTools: 'child-1'`. `AGENTS.md` says workers are not top-level
navigation sessions: Bot threads are addressable from Home and Activity and
hidden from the main chat list, as Project threads are. Sidebar visibility is
the user's UI call; the contract lets the client tell them apart.

The `startedBy` tag is descriptive. Authority lives in Bot's store: a
`ChildBinding` keyed by `appSessionId` with its commitment and an assignment
epoch. Every effect checks the binding, never the tag.

Boundaries closed in one change (slice S3):

- `isProjectSession` becomes `isOwnedSession`, so ordinary and outside chat
  tools, ReportBack, Needs You and `SpawnedChats` neither list nor target a
  Bot thread, including one still being created.
- `prWatchTools` and automation targets refuse owned chats.
- A user's archive or delete of a Bot thread is a user stop: Bot records a
  blocker on the commitment and never reopens it. Bot never archives.
- History adoption and runtime retirement keep `startedBy` and `botTools`.

The role reaches the provider before the first turn: `ProjectSessions.create`
takes the role, the summary records `botTools` at creation, and
`startLocalMcpServers`, autonomy and tool manifests are chosen from it on
create and resume.

### 4.3 Enforcement is proven per harness before any delegation

A setting is not a gate. A Bot session may run on a harness only where an
adapter-level test shows a gated action is stopped before it runs. The
matrix is data in the router, and a harness without a proven row is shown as
"not available to Bot" with the reason.

| Harness | Autonomy Bot uses | What stops a gated action | Status at design time |
| --- | --- | --- | --- |
| Claude Code | `high` | PreToolUse hook asks when `requiresApprovalReview` is true; the predicate covers Bot sessions | Provable once S6 lands |
| Codex | `medium` | `workspace-write` sandbox with no network: push, `gh`, deploys and writes outside the worktree must escalate, and the escalation is classified | Provable once S6 lands |
| Droid | `medium` | Droid's own risk-level asks, classified | Projects rely on it; needs a Bot adapter test |
| OpenCode | session policy | Every non-read action asks; ACP children cannot ask, so `task`, `subagent` and `execute` are denied | Needs a Bot adapter test |
| Devin | mode for `medium` | Unverified | Excluded until proven |

Rules:

- The beta ships with Claude Code and Codex proven; Droid, OpenCode and Devin
  join one at a time (slice S16). Customize shows the effective autonomy and
  any restriction, not "full access", when a harness runs lower.
- No-gate asks are allowed once by the sidecar and wake nobody; sandbox or
  writable-root requests and gated asks go to the user.
- A user cap on a child or the delegation policy is stored on the binding and
  reapplied on correction, restart, resume and model downgrade. Nothing
  raises it; `chat_update_settings` can only lower autonomy.
- Home follows the same matrix. Its own gated asks appear as approval cards
  in Home, where the user already is.

### 4.4 Decisions and questions have a typed owner

Bot keeps one `Decision` per exact native request:

```ts
interface Decision {
  id: string;                 // d_…
  chat: string;               // child appSessionId
  requestId: string;          // native request
  runtime: number;            // the child's provider runtime generation that issued it
  gate: GateKind;
  target: string;             // exact command or action, with its worktree
  ruleRevision: number;       // standing rules at classification
  state: 'open' | 'approved' | 'denied' | 'stale' | 'expired';
  result?: 'applied' | 'refused' | 'grant-issued' | 'grant-used' | 'grant-expired';
}
```

- **Gated request, callback live.** Bot lists it in one Home bundle. The
  user's choice (`bot.decision.settle`, a bridge command only the renderer
  can send) calls `respondToApproval` and records the acknowledged result.
  A standing rule written by the user settles a matching request the same way,
  with the rule's revision recorded.
- **Callback died** (restart, runtime retired, Stop). The decision turns
  `stale` and stays listed with "the chat will ask again". Approving it issues
  a one-shot grant for that exact command in that worktree and assignment
  epoch, with an expiry (the Projects pattern), and tells the child to retry;
  `SessionInteractions` consumes the grant when the same command is asked.
  Denying it tells the child, and nothing else is sent.
- **Never through the model.** No Bot tool settles a permission. `chat_message`
  text is never read as consent, and a child's answer is never consent.
- **Child questions** (the `ask` tool or a native question) go to Bot's inbox
  with the `requestId` and runtime. `chat_message { questionId }` answers a
  live native question through `respondToQuestion` and adds one history
  marker, "answered by the bot". If the question went stale, the outcome is
  `stale` and Bot's answer is sent as a framed message, not as the answer.
- **User-only settings.** Profile, Instructions, delegation, rules and quota
  change only through bridge commands. Home has no tool that writes them; if
  the user asks Bot in Home to rename itself, Bot points to Customize.

### 4.5 One intake for Home

Every user message to Home goes through `BotService` first: it is stored
durably as an inbox item, then delivered to the active segment ahead of any
background item. A message is never consumed by a candidate segment that
fails. Stop, pause and cancellation apply before the next background
delivery, and they cancel unadmitted starts, waits and deliveries for their
scope.

### 4.6 Intent first, then effect, then receipt

Every effect Bot causes is written as intent before it runs and settled
from its receipt:

- **Effect identity.** `(operation, authority, target, fingerprint)`, where
  `fingerprint` hashes the canonical input. The same identity returns the
  first result; the same key with a changed input is refused. Bot derives the
  identity itself; the model passes no key.
- **Child launch.** The intent records the child `appSessionId` (allocated
  before anything else), worktree path, branch and settings, then creates
  the worktree, then the session. On restart: a session with that id is
  adopted; a worktree without a session is reused for a fresh launch; neither
  means the launch never started and is retried once, then blocked.
- **Deliveries** (inbox to Home, Bot to child, PR fix prompts). `accepted`
  settles. `declined` is retried. `unknown` is reconciled against the target
  session's history; if the text is there it settles, otherwise the
  commitment shows a blocker. Bot never treats `unknown` as consumed.
- **PRs, artifacts, notifications.** The intent names the expected output;
  reconciliation looks for it (the branch's PR, the artifact version, the
  notification id) before retrying.
- Mutations revalidate the binding, generation and revision after every
  await and immediately before the effect.

### 4.7 Fewer tools, with the semantics fixed

| Kept | Folded, deferred or dropped |
| --- | --- |
| `item_save`, `item_list`, `item_finish` | |
| `chat_start`, `chat_list`, `chat_read`, `chat_message`, `chat_update_settings`, `chat_stop` | `chat_send_now` is `chat_message { now: true }`; `chat_resume` is `chat_message`; withdraw, fork, compact, rename are user controls; archive is dropped (4.2) |
| `route` (includes limits) | `check_limits` |
| `pr_status`, `watch_set`, `watch_cancel` | |
| `ask_user` (human choices only) | |
| Library `artifact_read`, scoped `artifact_save` | Bot copies; `source_list` and `source_read` (Home reads natively) |
| | `verify_run` dropped; see 4.8 |

Fourteen Bot verbs plus two Library verbs. Children get `report`, `ask` and
`request_gate`, plus the scoped Library server. Fast mode, context window and
interaction mode are not exposed to Bot in the beta; `chat_read` reports them
as read-only. Source watches, quiet hours and watch expiry are deferred; the
only watch kinds are `pr` and `time`.

### 4.8 Evidence the sidecar can retrieve, without running model commands

Revision 1 had Node run a model-supplied command. Gate classification is not
a sandbox, and DROIDEX has no contained runner, so `verify_run` is dropped.
Each evidence kind is read by the sidecar from its owner:

| Kind | Read by the sidecar | Bound to |
| --- | --- | --- |
| `ci` | `gh` for the PR's current head; requires a non-empty rollup, every required check present and passed, none pending. Missing, draft or unknown is not green. | head SHA |
| `pr` | PR state, mergeability and review decision at the current head | head SHA |
| `review` | A child report from a chat other than the author, naming findings and the head it read | head SHA |
| `check` | A child report of a check it ran (command, exit code, output tail) in its own sandbox, from a chat other than the author | worktree fingerprint |
| `artifact` | `readArtifact` of the exact version | `(artifactId, version)` |
| `answer` | The user's settled decision | decision id |

The worktree fingerprint is `HEAD` plus a tree hash of the working tree
including untracked files (a temporary index and `git write-tree`), so two
different dirty states never match. `item_finish` rereads each bound fact and
marks evidence stale when the head or fingerprint moved. "Independently
verified" means a different chat (usually on a different harness) produced
the check or review, and the sidecar confirmed the binding.

### 4.9 Routing: capability, then fit, then quota; the user's pins first

`route { commitmentId, kind, depth, prefer? }`; `kind` is `implement`,
`review`, `investigate` or `write`; `depth` is `deep`, `standard` or `light`,
judged by the model from the task. Node never guesses difficulty.

1. **Eligible.** Harness enabled and proven (4.3); login enabled; the tools
   the kind needs (worktree and shell for `implement`, PR access for
   `review`); quota line not crossed (4.10).
2. **User pins** win outright: a pinned harness, login, model or effort per
   kind.
3. **Model and effort.** `standard` uses the login's default model at its
   default effort. `deep` uses the login's catalog-flagged strongest model
   at its highest advertised effort below `max`; `light` uses the login's
   lightest listed model at its lowest advertised effort. When the catalog
   does not flag strongest or lightest, the default is used and the result
   says so. No price tiers and no per-model taxonomy.
4. **Order.** `prefer` (review on a different harness from the author);
   continuity (the commitment's existing child); headroom on the binding
   window; earliest reset; spread across logins.
5. **Droid pools.** Standard blocked with `afterStandard: droid_core` keeps
   Core models eligible on the Core window; `extra_usage` is eligible only
   with the user's spend grant; `refused` skips the login with its reset.
   Main, Alt and Alt 2 are separate accounts.

The result lists up to five candidates with a reason each and the skipped
logins with theirs. `chat_start` re-checks the chosen candidate at the
dispatch boundary and returns the fresh ranking if it went stale. A running
child never moves harness or login; it waits for the reset or Bot lowers its
model within the same login.

### 4.10 A quota stop line, not a budget

A reading is an aggregate per account, cached for a minute, and a turn's
cost is unknown in advance, so the beta does not promise a hard budget. It
promises a stop line:

- **One admission path.** Child starts, later sends, retries, PR fix
  deliveries and Bot's own background wakes all pass `BotService.admit`,
  serialized, so two dispatches never read the same headroom.
- **Rule.** Admit to a login only while every window it reports is below the
  user's share (default 90%), the reading is fresh (refreshed if older than a
  minute) and no admitted turn on that login has started since the reading.
  The overshoot is bounded by turns already running when the line is crossed.
- **Stale or missing meters** are treated as at the line. Harnesses with no
  meters (OpenCode, Devin, Droid with an API key) get unattended work only
  with the user's unmetered grant. Droid extra usage needs a spend grant.
- **Accounting.** In-flight Bot turns per login are in the store so a restart
  keeps them; usage is attributed to Bot by session, the quota pool to the
  account.
- **At the line.** Pause new dispatch, notify once per window, keep recording
  reports and results, recheck at the reported reset. The user's own Home
  messages, Stop and Customize always work.

### 4.11 PR work: one writer, many readers

- **One fix owner per PR**, as `PrAutoFixService` already enforces. A
  commitment that needs a fix sets the watch on the child that owns the
  branch. Other commitments observe the same PR through `pr_status` and
  signals, without a watch.
- **Read and fix are separate authorities.** A review child reads the PR and
  reports; it never gets the watch and runs in a read-only worktree.
- **One writer per branch.** `chat_start` refuses a second writer child on a
  repository branch that an owned child already writes.
- **Admission.** A fix prompt for a Bot child is delivered by `BotRuntime`
  through admission, generation, pause and cancellation checks. A paused
  delivery stays pending with its feedback and is sent on resume.
- **Stop.** The watch ends when its commitment settles, its child is stopped,
  or the PR merges or closes.

### 4.12 Home segments, settings and replacement

Home is an ordered list of segments, each an app session with purpose `bot`
and `botTools: 'home-1'`. Three numbers stay distinct: the Home generation
(bumps on a committed replacement), each live runtime's generation, and each
child binding's assignment epoch.

**Same harness, model or effort.** `bot.home.updateSettings` with
`expectedGeneration` and `expectedRevision` becomes `session.updateSettings`
on the active segment. Each field settles from its own acknowledgement; a
restrictive change applies first; dependent sends hold until every field
settles; a failure keeps the confirmed value.

**Other harness or account.** Serialized, one at a time:

1. **Prepare.** Validate the target with the catalog, the proven matrix and
   `HarnessLimits`. Never call the outgoing model.
2. **Fence.** Hold background delivery. Let the running Home turn finish or
   stop it on the user's request. Cancel the old segment's open native
   requests and record their decisions as `stale`.
3. **Candidate.** Open a new segment with the Home manifest registered before
   its first native start. The candidate has no authority and receives no
   user input until commit.
4. **Commit.** One store write: segment active, generation + 1, settings
   confirmed. Then close the old runtime; a late result from it is refused by
   generation.
5. **Continue.** Deliver the checkpoint, then queued user messages, then the
   inbox.

A failed candidate is closed; the old segment stays active and nothing in
the inbox was consumed.

**Checkpoint.** Built from `BotRecord` only: profile at its revision, open
commitments with criteria and evidence state, live children, PR heads, open
decisions, next actions, and the user's messages since the last verified
result in their own words, bounded to 8,000 characters (oldest first out).
No provider ids, secrets or data outside the destination's grant.

**Tool manifests.** Codex freezes declarations at thread start. Both
manifests carry a version (`home-1`, `child-1`) stored on the summary.
Resuming a Codex thread whose version differs is refused, as for Projects;
Bot then replaces Home through the steps above, or replaces a child on the
same harness in the same worktree with a checkpoint of its assignment, or
shows the child as paused when replacement is not possible. Its decisions go
`stale`.

**Profile and Instructions.** They reach a runtime as the role layer at
launch, resume, compaction and replacement, and as a "From DROIDEX, not the
user" settings block on the next delivered turn when the revision changed.
The delivered revision is stored per live runtime, so a replacement always
starts current.

## 5. Architecture

### 5.1 Files

```text
packages/protocol/src/bot.ts            Bot types: profile, home, commitments, evidence, decisions, activity, files, customize, events
packages/protocol/src/wire/bot.ts       Zod schemas for bot.* commands and events
packages/protocol/src/sessions.ts       purpose 'bot'; startedBy { by: 'bot' }; botTools
packages/protocol/src/wire/bridge.ts    summary schema for the new members; bot event validation
packages/protocol/src/commands.ts       BotCommand in the command union
packages/protocol/src/events.ts         BotEvent in the event union
packages/protocol/src/index.ts          export bot.ts
packages/protocol/src/wire.ts           export wire/bot.ts
sidecar/src/bot/botStore.ts             versioned JSON document, atomic writes
sidecar/src/bot/BotService.ts           sole writer; serialized mutations; effect ledger; admission; snapshot
sidecar/src/bot/BotRuntime.ts           session observation, delivery, child bindings
sidecar/src/bot/botInbox.ts             durable inbox, claim, deliver, reconcile, digest
sidecar/src/bot/childLaunch.ts          launch intent, worktree, create, adopt on restart
sidecar/src/bot/decisions.ts            decisions, grants, question routing
sidecar/src/bot/homeSwitch.ts           in-place settings and cross-harness replacement
sidecar/src/bot/botTools.ts             Home tools
sidecar/src/bot/childTools.ts           child tools
sidecar/src/bot/botMcpServer.ts         droidex-bot server and Codex declarations per manifest
sidecar/src/bot/botGuidance.ts          Home and child guides, user layer, checkpoint text
sidecar/src/bot/botRouter.ts            route (4.9) and the enforcement matrix (4.3)
sidecar/src/bot/evidence.ts             evidence reads and item_finish checks
sidecar/src/bot/views.ts                Activity and Files projections
sidecar/src/bot/bridge.ts               bot.* command validation and replies
src/features/bot/client.ts              renderer client and store for the contracts (no UI)
```

### 5.2 Store

One JSON document, `bot/bot.json` under the history directory, version 1,
written atomically; an unknown version is refused, never overwritten. One
Bot today; the record is keyed by `botId` so more Bots later is additive.
There is no archive file: settled commitments stay in the document until
measured growth says otherwise.

```ts
interface BotRecord {
  botId: string;
  seq: number;                          // advances with every committed visible change
  profile: { name?: string; personality?: string; appearance?: string; instructions?: string; revision: number };
  home: {
    segments: { appSessionId: string; provider: ProviderKind; droidProfile?: DroidProfile; manifest: string; startedAt: number }[];
    active: string;
    generation: number;
    settings: { provider; droidProfile?; modelId; reasoningEffort?: ReasoningEffort; revision: number };
    pending?: { requestId: string; settings; fields: Record<string, 'pending' | 'applied' | 'rejected'> };
    deliveredProfileRevision: Record<string, number>;   // per live runtime
    paused: boolean;
  };
  delegation: { harnesses: HarnessGrant[]; pins: RoutePin[]; workspaces: string[]; unmetered: boolean; spend: boolean; quotaShare: number; revision: number };
  rules: StandingRule[];                // user-written only
  commitments: Commitment[];
  children: ChildBinding[];             // appSessionId, commitmentId, epoch, provider, login, worktree, branch, writes, autonomyCap, manifest
  intents: Intent[];                    // effect identity, state: pending | done | unknown | failed, result
  inbox: InboxItem[];                   // durable; claimed, delivered, settled
  decisions: Decision[];
  grants: Grant[];                      // one-shot, exact, expiring
  watches: Watch[];                     // pr and time, with their commitment and condition
  admission: { inFlight: Record<string, number>; lineCrossed?: Record<string, number> };
}

interface Commitment {
  id: string; title: string; goal: string; scope: string;
  criteria: { id: string; text: string; evidence: EvidenceKind; satisfiedBy?: string }[];
  status: 'waiting' | 'ready' | 'running' | 'needs-user' | 'paused' | 'verified' | 'failed' | 'cancelled';
  preview: string;                      // written by the sidecar from events, never by the model
  blocker?: { kind: BlockerKind; text: string; decisionId?: string; chat?: string };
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
  Children -- report / ask / request_gate --> BotService
  Children -- native asks --> SI[SessionInteractions] -->|no gate| Allow[allow once]
  SI -->|gated| Decisions --> User
  PrAutoFixService -- signal --> BotService
  PrAutoFixService -- fix prompt, via admission --> Children
  BotService -- ordered events --> Renderer
```

### 5.4 Lifecycle hooks, mapped to code

| Moment | Where it hooks | What happens |
| --- | --- | --- |
| Boot | `whenSessionsKnown`, then `BotService.open` | Reconcile intents, claimed inbox items, decisions (live callbacks are gone, so open ones go `stale`), due timers and in-flight counts. Nothing dispatches until this ends. |
| Home or child created or resumed | `startLocalMcpServers` by `botTools`; `SessionLifecycle` resume check | Role manifest, guide, current profile revision; a Codex manifest mismatch is refused and handled by 4.12. |
| User message to Home | bridge `bot.home.send` | Stored, then delivered before background items. |
| Child report, ask, gate | child tools; `SessionInteractions` | Inbox item; native asks classified; gated asks become decisions. |
| Child turn ends | session observer, `transcriptEnding` | With a report: settled by the report. Without one: one inbox item "ended without a report" with the tail. Never treated as done. |
| PR change | `PrAutoFixService` signal | Update the PR record and evidence; wake Home only for the kinds in 5.8. |
| Timer due | one timer for the earliest due item | |
| Home turn ends | observer | Deliver the next batch if any; otherwise nothing. |
| Before a tool effect | `botTools` handler | Caller is the active segment at the current generation; target binding owned and current; revisions checked; checked again before the effect. |
| Stop, revoke, shutdown | `BotService.close`, `homeSwitch` | Invalidate authority before awaiting cleanup; keep inbox, intents and decisions. |

### 5.5 Wire contracts

Every command carries `requestId`. Replays within a run return the first
reply (`sidecar/src/projects/bridge.ts` pattern); effects are deduped by the effect
ledger, not by this map.

| Command | Reply |
| --- | --- |
| `bot.snapshot` | `bot.snapshot` (below) |
| `bot.home.read { before? }` | `bot.home.page { messages, nextCursor }` across segments, with segment dividers |
| `bot.home.send { text, attachments? }` | `bot.home.queued { messageId }`; later `bot.home.delivered { messageId, segment }` |
| `bot.home.stop` | `bot.result` |
| `bot.home.updateSettings { expectedGeneration, expectedRevision, changes }` | `bot.home.settings { requestId, fields: { [field]: 'pending' or 'applied' or 'rejected', reason? }, confirmed }`, then one event per settled field |
| `bot.activity.list { cursor?, filter? }` | `bot.activity.page { rows, nextCursor }` |
| `bot.activity.read { commitmentId }` | `bot.activity.detail` |
| `bot.files.list { cursor? }` | `bot.files.page { rows, nextCursor }` |
| `bot.files.open { ref }` | `bot.files.opened { path or artifactId, version }` or `{ unavailable: 'missing' or 'revoked' }` |
| `bot.profile.update { expectedRevision, name?, personality?, appearance?, reset? }` | `bot.result` |
| `bot.instructions.update { expectedRevision, text }` | `bot.result`; a conflict returns the current text and revision |
| `bot.delegation.update`, `bot.rules.update` | `bot.result` |
| `bot.pause`, `bot.resume`, `bot.commitment.cancel`, `bot.commitment.pause`, `bot.commitment.resume`, `bot.commitment.steer { text }` | `bot.result` |
| `bot.decision.settle { decisionId, revision, choice }` | `bot.result` with the decision's new state and result |

`bot.result` is `{ ok: true, seq } | { ok: false, code, message, current? }`.

**Snapshot.** `botId`, `seq`, profile with revision and instruction limit,
Home (generation, active segment, confirmed and pending settings, paused,
busy, queued messages), Customize options per harness (proven or not and
why, effective autonomy, models with advertised efforts and default, logins
and their connection state), delegation and rules with revisions, quota line
state per login, open decisions with ids and revisions, and the first
Activity page.

**Events.** One ordered envelope: `{ type: 'bot.event', botId, seq, event }`,
where `event` is `changed` (snapshot fields), `activityChanged { row }`,
`activityRemoved { commitmentId }`, `homeMessage`, `homeSettings`,
`decisionChanged` or `filesChanged { ref }`. Several events may share a
`seq` when one commit changed several things; the client applies them all.
A client that sees a gap, or reconnects, requests `bot.snapshot` and refreshes
any open detail; the snapshot's `seq` is the watermark and older events are
dropped.

**Activity row.** `{ commitmentId, title, sourceMessageId, status, preview,
blocker?, changedAt, revision, actions, outputs }`. The client maps `status`
to its label; only `verified` maps to Completed. `actions` are the commands
valid at this revision. Cursors are keyset `(changedAt, commitmentId)` so a
row moving to the top while paging is neither lost nor shown twice.

**Activity detail.** The row plus criteria with evidence state (verified,
stale, missing) and the bound fact, the timeline, children with harness,
model and status, PRs with head and CI state, open decisions, and the
source message.

**Files row.** `{ ref, title, kind, version, commitmentId, chat, createdAt,
available | unavailable: 'missing' or 'revoked' }`. Only outputs Bot
recorded on a commitment are listed, not every file a child touched.

### 5.6 Tool contracts

- **Stable references.** Commitments `c_…`, children by `appSessionId`,
  decisions `d_…`, questions by `requestId`. Titles are never targets.
- **Typed inputs, small outputs.** Zod objects with enums; short JSON results
  with the fields the next call needs and `next` when there is an obvious
  next step. Reads are bounded and indexed: `chat_read` returns at most the
  last reply's final 4,000 characters, the open question word for word and
  the settings; `item_list` returns one line per commitment with a change
  cursor.
- **Receipts.** Every effect returns its state: `queued`, `accepted`,
  `unknown` or `withdrawn`, with a stable delivery id.
- **Refusals teach** in one sentence with the rule and the fix.

| Tool | Input | Result |
| --- | --- | --- |
| `item_save` | `{ id?, title, goal, scope, criteria: [{ text, evidence: 'ci' or 'pr' or 'review' or 'check' or 'artifact' or 'answer' }], expectedRevision? }` | `{ id, revision, status }` |
| `item_list` | `{ status?, since? }` | rows and `cursor` |
| `item_finish` | `{ id, claims: [{ criterionId, evidenceId }], summary }` | `{ status: 'verified' }` or `{ status: 'unverified', missing, stale }` |
| `chat_start` | `{ commitmentId, brief, doneWhen, workspace, writes: 'branch' or 'read-only', route: candidate or 'auto', kind, depth }` | `{ chat, harness, login, model, effort, autonomy, branch?, delivery }` or a refusal with the fresh ranking |
| `chat_list` | `{ commitmentId? }` | owned chats with status (working, waiting on Bot, waiting on user, idle, failed, limited until …) |
| `chat_read` | `{ chat }` | status, open question, reply tail, branch, head, fingerprint, settings with each option and how it applies, PR |
| `chat_message` | `{ chat, text, questionId?, now? }` | `{ deliveryId, state }`; with `questionId`, `answered` or `stale` |
| `chat_update_settings` | `{ chat, expectedRevision, model?, effort?, autonomy? }` | per field `applied`, `pending` or `rejected` with reason; autonomy only lowers |
| `chat_stop` | `{ chat }` | `{ stopped: true }`; a user stop blocks automatic resumption |
| `route` | `{ commitmentId, kind, depth, prefer? }` | candidates and skipped logins (4.9) |
| `pr_status` | `{ pr }` | head, required and other checks at that head, review decision, unresolved threads, mergeable, owner chat |
| `watch_set` | `{ commitmentId, kind: 'pr' or 'time', pr?, chat?, at?, until: condition, reason }` | `{ watchId }` |
| `watch_cancel` | `{ watchId }` | `{ cancelled: true }` |
| `ask_user` | `{ items: [{ commitmentId, question, options, recommendation, sourceRef }] }` | `{ decisionId }`; the answer arrives as an inbox item |

Child tools: `report { status: 'working' or 'done' or 'blocked' or
'needs-input', summary, evidence?: [{ kind: 'check' or 'review', command?,
exitCode?, head, findings? }], next }`, `ask { question, options? }` (answered
by Bot) and `request_gate { action, command?, reason }` (answered by the
user).

### 5.7 Polling and signal

Node watches, compares and summarises; a model turn starts only when Bot has
something to decide.

| Source | Mechanism | Cadence |
| --- | --- | --- |
| Children | Session events (turn ended, question, permission, failure, limit). | event |
| Pull requests | `PrAutoFixService` only: one watch per PR, seen-item baselines per head, fast polling while checks are pending. | its existing cadence; nothing without a watch |
| Quota resets | One timer at the earliest reset Bot waits on. | reset time |
| Stalls | One timer at the earliest stall deadline, rearmed by events. | deadline |
| Due watches | One timer at the earliest `time` watch. | deadline |

**PR signals to Bot** (typed `{ pr, head, kind, checks, unresolved }`):
green at a new head, ready to merge, merged or closed, the child's fix turn
failed, the watch errored persistently, or the same check failed at a new
head after the child already attempted that fix (a plateau). CI failures,
review comments and conflicts go to the owning child, not to Bot. Signals
are deduped by `(pr, head, kind)` with backoff per source.

**Stalls.** A child is classified when its deadline passes: turn failed or
ended without a report (one inbox item), intentionally waiting (no item),
running a long command with recent output (no item), or silent with no
output (one assessment item). A further item comes only with new evidence
or at a recovery deadline Bot set.

**One digest per wake.** Items coalesce while Home is busy or within half a
second, grouped by commitment with ids:

```text
From DROIDEX, not the user. 3 updates.
c_1 Fix the auth test: chat_a reported done at 4f2c1e0; CI green at 4f2c1e0 (6/6 required). Next: verify and finish.
c_2 Review PR 904: chat_b asks q_7 "Treat the token refresh race as in scope?" (options: yes, no).
c_3 Draft release notes: the user approved d_2.
```

Superseded reports collapse to the latest ("and 2 earlier"). Questions and
decisions are never collapsed or dropped, and the latest evidence reference
is kept. An item that changes nothing Bot can act on settles without a turn.

## 6. Risks

| Risk | Mitigation |
| --- | --- |
| A harness runs a gated effect unasked | Matrix in 4.3, adapter-proven per harness before delegation; unproven harnesses refused. |
| Approval acted on after its callback died | Decisions go `stale`; approval issues an exact, expiring, one-shot grant. |
| Duplicate child, PR or comment after a crash | Intent before effect; effect identity with fingerprint; reconcile `unknown`. |
| Home replacement races | Fence, generation on every tool call and delivery, single-write commit, stale results refused. |
| Quota overrun | Serialized admission, fresh readings, stale treated as at the line; overshoot bounded by running turns. |
| Two writers on one branch or PR | One writer per branch at `chat_start`; one fix owner per PR. |
| False green | Required checks present and passed at the current head; empty rollup is not green. |
| Codex frozen tools | Versioned manifests on the summary; mismatch refused and replaced. |
| Bot threads reached by ordinary tools | `isOwnedSession` at every boundary. |
| Protocol drift | One contract slice exporting types, schemas, unions and validation together; one real bridge round trip. |
| Noisy wakes | 5.7. |

## 7. Implementation slices

Each slice is one reviewable PR with one owner. A file has one owner at a
time; where two slices touch one file, the later slice depends on the
earlier. Every slice runs `npm run typecheck`, `npm run sidecar:typecheck`,
`npm run lint`, its focused tests, and `npm run docs:check` when docs change.
Nobody touches `sidecar/regression/`. Each PR gets the GPT-6.2 Sol review
`CLAUDE.md` requires.

### 7.1 Slices

| # | Slice | Files | After | Done when |
| --- | --- | --- | --- | --- |
| S1 | Contracts | packages/protocol/src/bot.ts, packages/protocol/src/wire/bot.ts, `packages/protocol/src/sessions.ts`, `packages/protocol/src/wire/bridge.ts`, `packages/protocol/src/commands.ts`, `packages/protocol/src/events.ts`, `packages/protocol/src/index.ts`, `packages/protocol/src/wire.ts` | none | Both typechecks pass; a summary with the Bot starter and `botTools` and every `bot.*` command and event parse through the bridge schemas; every consumer of `SessionPurpose` and `startedBy` handles the new members. |
| S2 | Store and BotService | sidecar/src/bot/botStore.ts, sidecar/src/bot/BotService.ts | S1 | Serialized mutations publish after commit; revisions on profile, instructions, delegation, rules; effect ledger with fingerprint; admission (4.10); snapshot. |
| S3 | Owned-session boundary | `sidecar/src/SessionManager.ts`, `sidecar/src/sidebar/SidebarSessions.ts`, `sidecar/src/sidebar/reportBack.ts`, `sidecar/src/sidebar/needsYou.ts`, `sidecar/src/sidebar/spawnedChats.ts`, `sidecar/src/pullRequests/prWatchTools.ts` | S1 | `isOwnedSession` replaces `isProjectSession`; ordinary and outside tools neither list nor target a Bot thread; PR watch on a Bot thread refused. |
| S4 | Home session and manifest | `sidecar/src/SessionManager.ts`, `sidecar/src/SessionLifecycle.ts`, `sidecar/src/sessionGuidance.ts`, `sidecar/src/index.ts` (BotService start and stop), sidecar/src/bot/botMcpServer.ts, sidecar/src/bot/botGuidance.ts, sidecar/src/bot/botTools.ts (`item_*`) | S2, S3 | Home opens and resumes with purpose `bot`, `home-1` registered before the first native start, guide and profile revision; a Codex manifest mismatch is refused; ordinary session tools are absent. |
| S5 | Inbox and Home intake | sidecar/src/bot/botInbox.ts, sidecar/src/bot/BotRuntime.ts | S4 | User messages stored then delivered first; claim, deliver, reconcile `unknown` against history; digest; target resolved at delivery. |
| S6 | Children on Claude Code and Codex | sidecar/src/bot/childLaunch.ts, sidecar/src/bot/childTools.ts, `sidecar/src/projects/sessions.ts`, `sidecar/src/SessionInteractions.ts`, `sidecar/src/library/libraryMcpServer.ts` (scoped mode), sidecar/src/bot/botTools.ts (`chat_*`) | S5 | Launch intent and restart adoption; child at `high` on Claude Code and `medium` on Codex with `child-1`; a gated command is asked and a no-gate one allowed once at the real adapter; autonomy cap survives resume; one writer per branch. |
| S7 | Decisions and questions | sidecar/src/bot/decisions.ts, sidecar/src/bot/BotRuntime.ts, sidecar/src/bot/botTools.ts (`ask_user`, `questionId`) | S6 | Bundled decisions; live settle applies once; restart turns them `stale`; approving a stale one issues a grant the re-ask consumes; Bot's answer never settles a permission. |
| S8 | Router | sidecar/src/bot/botRouter.ts, sidecar/src/bot/botTools.ts (`route`) | S2 (logic), S7 (tool file) | Matrix, pins, defaults, Droid pools; stale candidate refused at `chat_start`. |
| S9 | Admission everywhere | sidecar/src/bot/BotRuntime.ts, `sidecar/src/index.ts` (fix delivery for Bot children) | S8 | Starts, sends, retries, fix deliveries and background wakes pass one admission; line crossed pauses and notifies once; Home user messages still deliver. |
| S10 | PR ownership and signals | `sidecar/src/pullRequests/PrAutoFixService.ts`, `sidecar/src/pullRequests/prSnapshot.ts`, sidecar/src/bot/botTools.ts (`pr_status`, `watch_*`) | S9 | Bot-owned watch without `maxWakes`; typed signals per 5.7; required checks distinguished from an empty rollup; paused delivery kept. |
| S11 | Evidence and finish | sidecar/src/bot/evidence.ts, sidecar/src/bot/botTools.ts (`item_finish`) | S10 | Every kind in 4.8 read from its owner; fingerprint detects a second dirty state; stale evidence refused. |
| S12 | Home settings and replacement | sidecar/src/bot/homeSwitch.ts | S7 | Field-level settle; fence, candidate, single-write commit; failed candidate leaves Home and inbox intact; stale results refused. |
| S13 | Activity and Files views | sidecar/src/bot/views.ts | S11 | Rows, detail, files with keyset cursors and availability. |
| S14 | Bridge | sidecar/src/bot/bridge.ts, `sidecar/src/index.ts` (command routing) | S12, S13 | Every command in 5.5; ordered envelope; one real round trip with reconnect. |
| S15 | Renderer client | src/features/bot/client.ts | S14 | Validated snapshot and events; gap or reconnect refetches; open detail refreshed. No UI. |
| S16 | Droid, OpenCode, Devin | the adapter file for each harness, sidecar/src/bot/botRouter.ts (matrix row) | S6 | Per harness, an adapter test shows a gated action asked; only then is its row proven. |
| S17 | Real-harness verification | isolated profile, scratch repository | S15 (S16 per harness) | Section 8. |

**Lanes.** S1, then S2 and S3 in parallel, then S4 → S5 → S6 → S7. After S7:
S8 → S9 → S10 → S11 in one lane, S12 and S16 in others. S13 after S11; S14
after S12 and S13; S15; S17. `botTools.ts`, `BotRuntime.ts` and `index.ts`
are touched by several slices in dependency order only.

**Mapping to the Project's tasks.** "Build Bot runtime, persistence and
continuity": S1 to S5 and S12. "Build autonomous orchestration and routing":
S6 to S11 and S16. "Build Activity, Files and Customize contracts": S13 to
S15. "Verify Bot end-to-end on real harnesses": S17.

### 7.2 Tests worth writing

Tests sit at the owner's boundary and prove an invariant, not a setting. No
snapshot tests of prompt text, no mocks calling mocks, no type restatements.

| Slice | Test | Guards |
| --- | --- | --- |
| S1 | A real sidecar snapshot and every event round-trip through the bridge schemas | contract |
| S2 | A write interrupted before rename leaves the previous document readable; an unknown version is refused | crash safety |
| S2 | Concurrent edits with one stale `expectedRevision` change nothing for the stale one | conflicts |
| S2 | The same effect twice returns the first result; the same effect with a changed input is refused; both survive restart | effect identity |
| S3 | An ordinary chat's `session_list` and `session_message` neither see nor reach a Bot thread, including one being created | ownership boundary |
| S4 | A rename reaches a resumed runtime as the new revision with one name | profile delivery |
| S5 | An `unknown` delivery found in history settles; one not found becomes a blocker | receipt reconcile |
| S5 | A user message queued behind background items is delivered first | intake priority |
| S5 | A long run of child reports is all delivered with no user message, and a duplicate state settles without a turn | no cap, no noise |
| S6 | On each proven adapter, a gated command from a Bot child is asked and a no-gate command allowed once | enforcement |
| S6 | A crash after the launch intent and before create adopts or relaunches exactly one child | launch intent |
| S7 | After restart, approving a stale decision lets exactly the re-asked command run once | approval recovery |
| S7 | Bot's answer to a question never settles a permission | consent boundary |
| S8 | A user pin wins; Droid Standard blocked with `droid_core` keeps Core eligible, with `refused` skips with its reset | routing |
| S9 | Two concurrent dispatches at the line admit at most one; a stale reading admits none | admission |
| S10 | A failing check reaches the owner child and Bot gets no signal; a repeated failure after a fix attempt gives one plateau signal | signal routing |
| S10 | An empty rollup or a missing required check is not green | false green |
| S11 | A second dirty edit after a check makes its evidence stale | fingerprint |
| S12 | A tool call or late result from the replaced segment is refused; a failed candidate consumes no input | replacement |
| S12 | Overlapping settings requests settle per field without an earlier ack overwriting a later request | settings race |
| S14 | Reconnect after missed events: snapshot watermark, refreshed detail, no duplicate rows | reconnect |

Timer behaviour is tested with a fake clock at admission. Existing Projects,
ReportBack and Needs You tests stay unchanged except where a slice names the
assertion it changes.

## 8. Real-harness verification

Isolated profile (seeded `HOME`, isolated `DROIDEX_USER_DATA_DIR`, ports
4100 to 4109), a scratch GitHub repository the user owns, authorized model
accounts, and a bridge script before any UI exists. Every model prompt goes
to the cheapest eligible model unless the step tests routing.

1. Start with no setup: Home is **Bot** on the recommended proven harness.
2. Give the three-outcome request against a scratch repo with a failing auth
   test, an open PR to review and a release-notes task. Three commitments,
   three children on at least two harnesses, started concurrently.
3. A child asks through `ask` and through its native question tool; Bot
   answers both; the history shows "answered by the bot"; no approval was
   settled.
4. A gate that none of the three outcomes needs (a workflow dispatch on the
   scratch repo) and a second unrelated gate arrive as one bundle. Restart
   with both pending: both show `stale`. Approve one, deny one; the approved
   command runs once on re-ask, the denied one never.
5. Push a fix with a failing required check, then a review comment. The
   owning child fixes both; a different chat's `check` evidence and CI are
   bound to the new head.
6. One final Home message links the fix PR, the reviewed PR and the Library
   brief at its version. Nothing merged, deployed or published.
7. Sibling scenario: deny a gate an outcome needs. That commitment ends
   `needs-user` with the reason; the others verify.
8. Rename to Scout and set a personality while children run; restart;
   replace Home Claude Code → Codex and back; reset each field. Same `botId`,
   commitments, children (harness, model, worktree unchanged), decisions.
9. Change Reasoning during a live Home turn: applied next turn; an
   unsupported effort refused; no child changed.
10. Lower the quota line below current use: one notice, no new dispatch,
    reports still recorded; raising it resumes dispatch.
11. Kill the sidecar after a launch intent, after a delivery and after a PR
    creation: no duplicate children, comments, PRs or rows.
12. Activity, Files and Customize through the bridge: three stable rows, an
    actionable blocker, a verified row, versioned files, an Instructions
    conflict, reconnect after missed events, continuity across replacement.
13. Measured over a short idle window with nothing pending: zero model calls
    (the long idle case is covered by the fake-clock tests).
14. Ordinary chats and a Project behave as before (`npm run test:ci`, the
    Projects tests, one live Project task).

Record per harness what ran live, what only ran in tests, and what is
unsupported, including enforcement, compaction and restart, live settings
and stop races.

## 9. Review findings and what changed

| Finding | Verified in code | Change |
| --- | --- | --- |
| P0 Autonomy settings do not enforce gates | Yes: review is Project-worker only in `SessionInteractions` | 4.3 matrix, adapter-proven per harness; predicate extended in S6; unproven harnesses refused |
| P0 `verify_run` and Library writes | Yes: no contained runner; `artifact_save` versions any id | `verify_run` dropped (4.8); scoped Library mode for Bot roles |
| P1 Approval recovery and provenance | Yes: Needs You keys by parent, one live request per source, callbacks in memory | Typed decisions with runtime and target; stale and grants (4.4); Needs You not used |
| P1 Top-level boundaries | Yes: wire rejects the starter; sidebar filters Projects only | `isOwnedSession`, wire change in S1, role through create (4.2) |
| P1 Home switch fencing and one intake | Agreed | Fence, candidate without input, single commit, intake through `BotService` (4.5, 4.12) |
| P1 Codex freezes both manifests | Yes: declarations only at `thread/start` | `home-1` and `child-1` versioned and checked on resume (4.12) |
| P1 Intent and unknown receipts | Yes: Projects settle `unknown` as consumed; `SpawnedChats` retries in memory | Intent ledger, effect identity, reconcile (4.6); `childLaunch` replaces `SpawnedChats` for Bot |
| P1 PR ownership and proof | Yes: empty rollup reads passed; fix delivery outside admission | One writer, read and fix split, admission, required checks, fingerprint (4.8, 4.11) |
| P1 Quota without holds | Yes: aggregated, cached readings | Renamed a stop line with serialized admission and stated overshoot (4.10) |
| P1 UI contract gaps | Agreed | Home commands, field settles, envelope, watermark, keyset cursors, files open (5.5) |
| P2 Tool semantics | Agreed | Receipts, bounded reads, archive dropped, deferrals named (4.7, 5.6) |
| P2 Wakes | Agreed | Plateau signal, stall classes, dedupe and backoff, decisions never dropped (5.7) |
| P2 Price as fit | Agreed | Capability and fit before quota; pins first; provider defaults (4.9) |
| P2 Tests and schedule | Agreed | Consolidated boundary tests; slices reordered with one owner per file (7) |
