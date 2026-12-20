# DROIDEX Bot: architecture blueprint and implementation plan

Status: design, not yet built. Written against `origin/main` at `48a95606d`
(Release DROIDEX v1.7.17). This file is the blueprint for the Bot Project's
build tasks. The product specification is the Library document "DROIDEX beta:
one autonomous bot" (`plan.md`); this file keeps its direction, records where
the code says otherwise, and cuts what the beta does not need.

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
| Runtime | One sidecar owner, `BotService`, with a versioned store: profile, Home (segments, harness, model, effort, generation, pause), delegation policy, commitments, children, PRs, runs, continuity checkpoint. Transcripts, Library, ReportBack and Needs You keep their owners. |
| Lifetime | Work continues with Home closed while the sidecar runs; missed timers and wakes recover on launch. A sleeping machine runs nothing. |
| Access | Home and children default to maximum autonomy; stricter user policy always wins and is restored on resume. |
| Home harness | One active Home harness, chosen only by the user in Customize. Same harness: in-place model and effort change. Other harness or account: checkpoint handoff from durable state, never from a model summary, and never a call to an exhausted model. No automatic Home switch, no child migration. |
| Delegation | Children are routed per assignment across enabled harnesses by suitability, tools, quota, reset time, cost, budget and continuity. Explicit user choices win. A child's harness and account are fixed at launch. |
| Tools | `chat_*` for delegated threads, `item_*` for commitments and evidence, `route`/`check_limits`, PR tools, watches, artifacts, `ask_user`. Typed inputs, stable references, never a title as a target. |
| Questions | Children's questions go to Bot first. Bot's answer is a normal user-role turn labelled "answered by the bot" and never counts as consent. |
| Gates | Merge to default branch, deploy, publish, act outside the authorized repository: only an authenticated user decision tied to request IDs, or a current user-written standing rule. Classified by effect, enforced in the sidecar, bundled in one Home message. |
| Hooks and wakes | Reuse sidecar lifecycle hooks. Node compares PR, CI, source and timer revisions; models are woken only for actionable change. No fixed caps on wakes, turns, children, PRs or retries; a user budget replaces them. |
| Budget | Quota share or daily spend across Home and children. Pause new dispatch once, notify once, keep recording, recheck at reset. |
| Commitments | Waiting, ready, running, verified complete, needs user, paused, failed, cancelled. Completion only through `item_finish` with evidence the sidecar can retrieve. |
| Recovery | Persist intent before effects; key by commitment, trigger revision and intended output; inspect before retrying; pause on ambiguity. |
| Activity | One row per user-visible commitment, sorted by last meaningful change; `bot.activity.list` / `bot.activity.read`; `bot.activityChanged` over the ordered stream. |
| Files | Outputs Bot made for the user, as Library and workspace references with version and originating commitment. |
| Customize | Character (name, appearance reference, personality), Instructions (user-authored, length-limited, revisioned), Harness & Model with independent Reasoning (Home only), capabilities read from their owners. `bot.home.updateSettings` with expected generation and revision. |
| Release test | "Fix the auth test, review PR 904, draft release notes": three parallel children, bot-answered questions, one bundled approval surviving restart, CI failure and review handled in the responsible child, one final message, nothing merged or published. |

Prompts: a stable Home role prompt and a scoped child prompt, assembled in
four layers (role and tools; user-controlled profile and instructions with
revisions; factual continuity; the current input, with user messages kept
apart from typed background events). Revisions delivered per runtime
generation; renames replace, never append.

## 2. Git state

```text
HEAD          48a95606d0b93987622158433db2c7cd1d368802
origin/main   48a95606d0b93987622158433db2c7cd1d368802  (fetched 2026-12-21)
```

The worker branch was cut at the latest `origin/main`. No Bot code exists yet;
`SessionPurpose` is still `'chat' | 'design' | 'mission-control'`.

## 3. What exists, and what Bot does with it

Verdict key: **reuse** as is, **extend** with a small owned change, **pattern**
means copy the design but not the class, **build** means new.

### Projects

| Symbol | File | Verdict |
| --- | --- | --- |
| `ProjectPort`, `ProjectSessions`, `ChatLaunch` | `sidecar/src/projects/sessions.ts` | **Reuse.** Creating, opening, delivering to and steering a chat, with the bind-before-first-turn and `isCurrent` checks. Already shared by `SpawnedChats`. |
| `classifyGatePrompt`, `GateKind` | `sidecar/src/projects/gateNet.ts` | **Reuse.** Effect-based classification of shell, MCP, file and delete requests into merge-to-main, deploy, delete, spend, send-outside. |
| `classifyApproval`, `worktreeGateContext`, `requestsSandboxAccess` | `sidecar/src/projects/gateApproval.ts` | **Reuse, extract one rule.** Move the "no gate → allow once, wake nobody; sandbox or writable-root → the user" decision out of `ProjectRuntime.gateOf` into a function beside these so Projects and Bot share one definition of gated. |
| `rankHarnesses`, `classifyModelCost` | `sidecar/src/projects/routing.ts` | **Reuse.** `routeTask` is PLAN-specific; Bot calls `rankHarnesses` directly with its own preference list. |
| `createThreadWorkspace`, `removeThreadWorkspace` | `sidecar/src/projects/threadWorkspace.ts` | **Reuse** for isolated child worktrees. |
| port ranges | `sidecar/src/projects/portRanges.ts` | **Reuse** so concurrent children do not collide on dev ports. |
| harness failure parsing, move offers | `sidecar/src/projects/harnessFailures.ts`, `sidecar/src/projects/failureOffers.ts` | **Reuse** the parsing (limit, sign-out, reset time). Bot never moves a child to another harness, so the move offers are not used. |
| `ProjectWakeQueue` | `sidecar/src/projects/ProjectWakeQueue.ts` | **Pattern.** Coalesce within 0.5 s or a running turn, never deliver into a running turn, claim → deliver → settle so a wake is delivered at least once, one timer for the earliest due wake, `gh pr view` polling only while a watch exists. Typed against `ProjectService`, so copy, do not generalise. |
| `setLead`, `stopReplacedLead`, `leadGeneration` | `sidecar/src/projects/ProjectRuntime.ts` | **Pattern** for Home switching: same harness changes the model in place with `setChatModel`; another harness opens a new chat woken from durable state, bumps the generation and interrupts the old one. |
| `PROJECT_WORKER_GUIDE`, `WORKER_REPORT_GUIDE` | `sidecar/src/sessionGuidance.ts` | **Pattern** for the child prompt. |
| `report`, `ask`, `request_gate` | `sidecar/src/projects/workerTools.ts` | **Pattern.** Bot children get the same three verbs from the Bot tool server. |
| `ProjectService`, `ProjectRuntime` as classes | `sidecar/src/projects/` | **Not reused.** Every step is keyed by project, task and worker and written through `ProjectService`; the semantics differ (a lead never works, three workers, five wakes, medium-autonomy lock, PLAN.md grammar). Bot is not a Project. |

### Sessions

| Symbol | File | Verdict |
| --- | --- | --- |
| `SessionManager.whenSessionsKnown` | `sidecar/src/SessionManager.ts` | **Reuse** as the boot gate before reconciling Bot state. |
| `startLocalMcpServers` / `projectTools.serve` | `sidecar/src/SessionManager.ts` | **Extend.** A session whose purpose is `bot` or whose `startedBy.by` is `bot` gets the Bot tool server instead of the ordinary session tools. |
| `SessionLifecycle` create, resume, steer, Send now, withdraw, interrupt, close | `sidecar/src/SessionLifecycle.ts` | **Reuse** for Home segments and children. |
| `session.updateSettings`, `SessionModelSettings` | `sidecar/src/SessionModelSettings.ts` | **Reuse** for in-place model, effort, autonomy, fast mode and window changes, with its per-request applied and failed settlements. |
| `SessionInteractions` | `sidecar/src/SessionInteractions.ts` | **Reuse** for request correlation by `requestId`; Bot decides who settles a child's request. |
| `SessionPurpose` | `packages/protocol/src/sessions.ts` | **Extend** with `'bot'` for Home segments. Ordinary session tools already refuse non-chat callers. |
| `SessionSummary.startedBy` | `packages/protocol/src/sessions.ts` | **Extend** with `{ by: 'bot'; botId; commitmentId }`. |
| `projectTools` tool-set version | `packages/protocol/src/sessions.ts` | **Pattern.** Codex freezes dynamic tools at `thread/start`, so record a `botTools` version on the summary and hand Home off when it is stale. |
| `sessionGuidance` | `sidecar/src/sessionGuidance.ts` | **Extend** with Bot Home and Bot child guides plus the user layer. |
| `ChildSessions` | `sidecar/src/ChildSessions.ts` | **Not used** for Bot children; see 4.2. |
| session runtime retirement and adoption | `sidecar/src/sessionRuntimeRetirement.ts`, `sidecar/src/sessionAdoption.ts` | **Reuse.** Idle Home and children release their processes; Bot state lives in its own store. |

### ReportBack, Needs You and sidebar delegation

| Symbol | File | Verdict |
| --- | --- | --- |
| `SpawnedChats.start` | `sidecar/src/sidebar/spawnedChats.ts` | **Extend.** Add a Bot starter beside `chatStarter` and `outsideStarter`; reuse its settings resolution, worktree cut, `checkOwner` and waiting-for-capacity retry. `MAX_WORKING = 8` does not apply to Bot. |
| `chatSettings`, `AUTONOMY_ORDER` | `sidecar/src/sidebar/chatSettings.ts` | **Reuse** to resolve harness, model, effort and folder against the live catalog. |
| `ReportBack` | `sidecar/src/sidebar/reportBack.ts` | **Not used for delivery.** Its `REPORT_WAKE_LIMIT` hold and starter-keyed inbox contradict a budget-limited Bot whose Home segment changes. Bot children report into the Bot inbox. The `turnEnded` observation point and `transcriptEnding` are reused for the child-ended-without-report case. |
| `transcriptEnding` | `sidecar/src/sidebar/transcriptEnding.ts` | **Reuse.** |
| `NeedsYou`, `NeedsYouStore` | `sidecar/src/sidebar/needsYou.ts`, `sidecar/src/sidebar/needsYouStore.ts` | **Extend.** `parentOf` only follows `by: 'chat'` starters. Add the `bot` branch keyed by `botId`, so items survive a Home switch, and let Bot list (never settle) them. User settlement through `needsYou.settle` already delivers to the asking chat. |
| `SidebarSessions.read` | `sidecar/src/sidebar/SidebarSessions.ts` | **Reuse** its status and tail folding for `chat_read`. |
| `session_*` tools | `sidecar/src/sidebar/sidebarMcpTools.ts`, `sidecar/src/sessionsMcpServer.ts` | **Not given to Home.** Bot gets its own `chat_*` verbs with owner checks; ordinary chats keep theirs unchanged. |

### Library

| Symbol | File | Verdict |
| --- | --- | --- |
| `LibraryService.saveArtifact`, `readArtifact`, `searchArtifacts`, `outputSessions` | `sidecar/src/library/LibraryService.ts` | **Reuse.** Files is a filtered read of artifacts whose origin session is Home or a Bot child, plus the commitment link Bot records. |
| `artifact_save`, `artifact_read` MCP tools | `sidecar/src/library/libraryMcpServer.ts` | **Reuse.** Home already receives the Library server; no Bot copies. |
| memory header | `sidecar/src/library/memoryHeader.ts` | **Reuse** for the continuity layer's permitted notes. |

### Routing and limits

| Symbol | File | Verdict |
| --- | --- | --- |
| `HarnessLimits.read` | `sidecar/src/providers/harnessLimits.ts` | **Reuse** for `route` and the budget check. |
| `AccountUsage` | `sidecar/src/providers/accountUsage.ts` | **Reuse** (behind `HarnessLimits`). |
| `UsageLimitError`, `usageLimitDetails` | `sidecar/src/providers/usageLimit.ts` | **Reuse** to tell a quota refusal from a failure. |
| usage ledger | `sidecar/src/usage/UsageSnapshot.ts`, `docs/usage.md` | **Reuse later** for a spend budget; see 4.8. |
| model catalog, efforts | `sidecar/src/modelCatalog.ts`, `sidecar/src/providers/catalog.ts` | **Reuse** for "exactly the efforts the model advertises". |

### PR automation

| Symbol | File | Verdict |
| --- | --- | --- |
| `PrAutoFixService` (`set`, `check`, `status`, `snapshot`) | `sidecar/src/pullRequests/PrAutoFixService.ts` | **Extend.** A Bot-owned watch is set on the responsible child, so CI failures and review comments go straight to the chat that owns the branch. Bot-owned watches have no `maxWakes` (the spec bans fixed caps); the budget pauses them instead. Every state change is also reported to `BotService` so Activity and evidence see it without a model turn. |
| `readPrSnapshot`, `viewPr`, `ghFailure` | `sidecar/src/pullRequests/prSnapshot.ts` | **Reuse** for `pr_status` and CI evidence at the current head. |
| `prWatchTools` | `sidecar/src/pullRequests/prWatchTools.ts` | **Pattern.** Bot's PR watch verb sets the child's watch with no wake limit. |

## 4. Decisions, and where the specification is changed

### 4.1 Shape: a new Bot owner over existing seams

`BotService` is the only writer of Bot state. `BotRuntime` holds the live
orchestration (inbox delivery, child observation, Home switching) and calls the
reused seams above. Two extractions happen first, as pure moves: the gate rule
from `ProjectRuntime.gateOf`, and nothing else until a second copy is proven
identical. Extracting a shared "delegated worker core" from
`ProjectRuntime.ts` now would add an owner-kind abstraction with one real user
and put Projects at risk before Bot exists. Backing Bot with a hidden Project
is ruled out by the specification and by the caps and files it would inherit.

### 4.2 Children are top-level chats, not `ChildSessions`

The specification names `parentAppSessionId + childSessionId` for child
identity. That pair belongs to provider-native subagents, which run on the
parent's harness and live inside the parent's runtime. Bot children run on any
harness, own a worktree, a PR watch and approvals, and must outlive a Home
handoff that replaces the parent session. They are top-level app sessions with
`startedBy: { by: 'bot', botId, commitmentId }`, exactly as Project workers
and `session_start` chats are top-level today. Ownership lives in Bot's store,
keyed by the child's `appSessionId`, never by a Home segment id.

Whether these chats appear in the sidebar is a UI decision; the contract lets
`sessions.list` tell them apart.

### 4.3 "Full access with gates enforced" means the highest level that still shows gates

At full access Codex and Droid stop asking, so a gated command never reaches
DROIDEX (`docs/projects.md`, "Running and resolving tasks"). Only Claude Code
keeps a pre-tool hook at full access (`claudeAutoFixHook` in
`sidecar/src/providers/claude/claudePermissions.ts`). The beta therefore uses
the Projects rule for Home and children alike: `high` on Claude Code; `medium`
on Codex, Droid, OpenCode and Devin, with every ask that classifies as no gate
allowed once by the sidecar and nobody woken. To the user this is full access:
only gated steps surface. Sandbox and writable-root requests go to the user.
OpenCode and Devin get delegated work only after the ACP permission path is
verified to ask at `medium` (the specification's provider table already
requires this). A user may lower a child further; nothing raises it.

### 4.4 Bot has its own inbox; ReportBack keeps ordinary chats

Bot needs one ordered, durable inbox for child reports, child questions, child
turns that ended without a report, PR and CI changes, timers, settled
decisions, budget resets and queued user messages. Delivery follows the
`ProjectWakeQueue` rules plus three of Bot's own: a queued user message is
delivered before background events; budget is checked before each delivery;
the target is resolved at delivery time to the current Home segment, so a
switch never strands a wake. There is no wake count limit.

### 4.5 Fewer tools than the specification lists

Twenty-eight verbs cost prompt space and model confusion. The beta keeps the
ones that change outcomes and folds the rest:

| Kept | Folded or deferred |
| --- | --- |
| `item_save`, `item_list`, `item_finish` | |
| `chat_start`, `chat_list`, `chat_read`, `chat_message`, `chat_update_settings`, `chat_stop` | `chat_send_now` becomes `chat_message { now: true }`; `chat_withdraw` stays a user control; `chat_resume` is `chat_message`; `chat_fork`, `chat_compact`, `chat_rename` are user controls for the beta; `chat_archive` happens when a commitment settles |
| `route` (its result includes the limits) | `check_limits` folded into `route` |
| `pr_status`, `watch_set`, `watch_cancel` | `pr_watch_set` / `pr_watch_status` become `watch_set { kind: 'pr' }` and `pr_status` |
| `ask_user` (one bundle, separate choices) | |
| `verify_run` (new; see 4.6) | `source_list`, `source_read`: Home already reads files natively inside its grants |
| Library `artifact_save`, `artifact_read` (existing server) | Bot copies of them |

Children get `report`, `ask` and `request_gate`, plus the Library server.
Section 5.7 gives each tool's exact contract.

### 4.6 The sidecar runs the check itself

"Command, workspace revision, exit code and result record" cannot be verified
from a child's word. `verify_run { commitmentId, workspace, command }` runs the
command in Node, in a granted workspace, through the same gate classification
(a gated command is refused), with a timeout, and stores the exit code, `HEAD`
commit, a dirty flag and the output tail as evidence. CI evidence is read with
`readPrSnapshot` at the PR's current head. Library evidence is a
`readArtifact` read-back. A review is a child report bound to the head commit
it reviewed. `item_finish` accepts only evidence records the sidecar wrote and
re-checks staleness: a newer head or a changed worktree marks earlier test
evidence stale.

### 4.7 Routing: the sidecar owns the facts, the model owns the difficulty

`rankHarnesses` today returns one row per harness or Droid login with that
login's default model, reads Droid's Standard pool only, and has no notion of
reasoning effort. Bot routes a (harness, login, model, effort) choice, so
`route` is new code that reuses `HarnessLimits`, the model catalog and
`classifyModelCost`.

**Input.** `route { commitmentId, kind, depth, prefer? }`. `kind` is
`implement`, `review`, `investigate` or `write`. `depth` is the model's own
call on the assignment: `deep` (disputed review, subtle auth or concurrency
bug, architecture), `standard` (ordinary implementation), `light` (formatting,
release notes from verified facts, mechanical edits). No keyword classifier in
Node: the model reads the task, the sidecar never guesses difficulty.

**Candidates.** One per eligible login and model, built from facts only:

| Source | What it contributes |
| --- | --- |
| Delegation policy | Which harnesses and Droid logins (Main, Alt, Alt 2) the user enabled; explicit pins win outright. |
| Model catalog | Every model the login can run now and exactly the efforts it advertises; Droid's live `availableModels`, Claude's catalog rows, Codex's model list. |
| `HarnessLimits` windows | Each login's five-hour and weekly use and reset time; for Droid both the Standard and the Droid Core pools, and the account's `afterStandard` rule. |
| `classifyModelCost` | Price band for the tier mapping and the cost tie-break. |
| Bot store | Live children per login (continuity and spread), the commitment's existing child and branch. |

**Tiers.** Per login, the sidecar maps catalog rows to tiers by price band
inside that harness: `deep` is the highest-priced model with its highest
advertised effort below `max`/`ultra`; `standard` is the login's default model
at its default effort; `light` is the lowest-priced non-free model at `low`
effort, or the free model when the login has one. Users may pin a model per
tier per harness in the delegation policy; that pin replaces the mapping.
Name ordering is never used.

**Pools and fallbacks.**

- **Droid Standard → Droid Core.** When a login's Standard window is blocked
  and `afterStandard` is `droid_core`, its Standard models drop out and its
  Droid Core models stay eligible, ranked by the Core pool's own window. When
  it is `extra_usage`, Standard models stay eligible only if the budget allows
  spend, and the result says the run draws on extra usage. When it is
  `refused`, the login is skipped with its reset time.
- **Droid logins.** Main, Alt and Alt 2 are separate accounts with separate
  pools; a blocked Main does not block Alt. Never start a login the user did
  not enable.
- **Claude Code and Codex.** One account each; a blocked window skips the
  harness with its reset time. Within the harness, a lighter tier stays
  eligible only when the provider reports per-model windows that allow it.
- **Running children never move.** A child that hits a limit keeps its harness
  and login; Bot waits for the reset (a timer from the reported reset time) or
  lowers that child's model within the same login with `chat_update_settings`.
  Droid's own automatic move to Droid Core is reported, not reversed.

**Ranking.** Filter by eligibility and the budget's quota share, then order
by: user pin; `prefer` from the model (review on a different harness from the
builder); continuity (the commitment's existing child first); quota headroom
on the binding window; earliest reset as a tie-break; spread across logins so
three children do not drain one window; price. The result lists the top five
with a one-line reason each and the skipped logins with their reason, so the
model can override within the list. `chat_start` re-checks the chosen
candidate at launch and fails with the fresh ranking if it went stale.

### 4.8 Budget without reservations

A token estimate before a turn is a guess, so atomic reservation of estimated
usage adds machinery that cannot be correct. The beta budget is a quota share
per harness window: dispatch to a harness only while each of its windows that
`HarnessLimits` reports is below the user's share (default 90%). Harnesses that
report no windows (OpenCode, Devin, Droid with an API key) are unmetered; Bot
dispatches unattended work to them only if the user allowed unmetered
harnesses, and says so. A daily spend limit, from the usage ledger's priced
rows, is a follow-up once the ledger is shown to be fresh enough. On
exhaustion: pause new dispatch and retries, keep recording, notify once per
exhaustion period, re-check at the reported reset.

### 4.9 Settings changes reach a live Home on its next turn

A system prompt cannot be edited inside a running provider session. The
profile and Instructions reach Home as the role layer at launch, restore and
handoff, and as a typed "From DROIDEX, not the user" settings block prefixed to
the next delivered turn when their revision changed since the segment last
acknowledged it. The block replaces earlier values by stating the full current
profile.

### 4.10 Home segments

Home is an ordered list of segments, each one an app session with purpose
`bot`. A same-harness model or effort change keeps the segment. A new harness,
account, a launch-only setting, or a stale Codex tool set opens a new segment
from a checkpoint built only from Bot state. The renderer shows segments as one
conversation with a divider, the way a Project shows a replaced lead.

## 5. Architecture

### 5.1 Files

```text
packages/protocol/src/bot.ts            Bot types: profile, home, commitments, evidence, activity, files, customize, events
packages/protocol/src/wire/bot.ts       Zod schemas for bot.* commands and events
packages/protocol/src/sessions.ts       SessionPurpose 'bot'; startedBy { by: 'bot' }; botTools version
sidecar/src/bot/BotService.ts           Sole writer of the store; revisions; seq; snapshot; read models
sidecar/src/bot/botStore.ts             Versioned JSON store, atomic writes (projects/atomicWrite.ts)
sidecar/src/bot/BotRuntime.ts           Observes session events, owns child bindings, inbox delivery, Home switch
sidecar/src/bot/botInbox.ts             Durable inbox delivery (ProjectWakeQueue pattern)
sidecar/src/bot/homeSwitch.ts           Prepare, checkpoint, candidate, commit, continue
sidecar/src/bot/botTools.ts             Home tools (item_*, chat_*, route, pr_status, watch_*, ask_user, verify_run)
sidecar/src/bot/childTools.ts           Child tools (report, ask, request_gate)
sidecar/src/bot/botMcpServer.ts         droidex-bot MCP server and Codex dynamic declarations
sidecar/src/bot/botGuidance.ts          Home and child guides, user layer, checkpoint text
sidecar/src/bot/evidence.ts             verify_run, CI, PR, Library and review evidence checks
sidecar/src/bot/botRouter.ts            route: candidates, tiers, pools, ranking (4.7)
sidecar/src/bot/homeSettings.ts         in-place Home model and effort changes
sidecar/src/bot/activity.ts             Activity and Files read models
sidecar/src/bot/bridge.ts               bot.* command validation and replies (projects/bridge.ts pattern)
src/features/bot/client.ts              Renderer bridge client and store for the contracts (no UI)
```

Each file stays a single owner. `BotService` and `BotRuntime` will be the
large ones; split by responsibility, not by line count.

### 5.2 Store

One JSON document, `bot/bot.json` under the history directory, version 1,
written atomically. One Bot today, so the document holds one record; the key
is `botId` so multiple Bots later is an additive change.

```ts
interface BotRecord {
  botId: string;                       // opaque, made once
  seq: number;                         // advances on every persisted visible change
  profile: { name?: string; personality?: string; appearance?: string; instructions?: string; revision: number };
  home: {
    segments: { appSessionId: string; provider: ProviderKind; droidProfile?: DroidProfile; startedAt: number }[];
    active: string;                    // appSessionId of the current segment
    generation: number;                // bumps on every committed switch
    settings: { provider; droidProfile?; modelId; reasoningEffort?: ReasoningEffort; revision: number };
    pendingSettings?: { requestId: string; settings; state: 'preparing' | 'waiting-turn' };
    deliveredProfileRevision: number;  // per active segment
    paused: boolean;
  };
  delegation: { harnesses: HarnessGrant[]; workspaces: string[]; unmetered: boolean; quotaShare: number; revision: number };
  rules: StandingRule[];               // user-written only
  commitments: Commitment[];
  children: ChildBinding[];            // appSessionId, commitmentId, provider, worktree, branch, settings, openQuestion?
  inbox: InboxItem[];                  // durable, claimed then settled
  decisions: Decision[];               // bundled gate and question requests shown in Home
  budget: { exhaustedSince?: number; noticeSentFor?: string };
}

interface Commitment {
  id: string; title: string; goal: string; scope: string;
  criteria: { id: string; text: string; evidence: EvidenceKind; satisfiedBy?: string }[];
  status: 'waiting' | 'ready' | 'running' | 'needs-user' | 'paused' | 'verified' | 'failed' | 'cancelled';
  preview: string;                     // factual, written by the sidecar from events, never by the model
  sourceMessageId?: string; nextAction?: string; nextWakeAt?: number;
  evidence: Evidence[]; timeline: TimelineEntry[]; outputs: OutputRef[];
  revision: number; changedAt: number; createdAt: number;
}
```

The timeline stores meaningful entries only (started, child started, question
answered, decision asked and settled, PR opened, CI changed, evidence recorded,
settled). Settled commitments older than 30 days move to `bot/archive.jsonl`,
which `bot.activity.list` pages into; no database is needed for the beta.

### 5.3 Runtime flow

```mermaid
flowchart LR
  User --> Home[Home segment: purpose bot]
  Home -- droidex-bot tools --> BotService
  BotService --> SpawnedChats --> Children[Children: startedBy bot]
  Children -- report / ask / request_gate --> BotService
  Children -- permission requests --> Gate[gate rule] -->|none| Allow[allow once]
  Gate -->|gated| NeedsYou --> User
  PrAutoFixService -- state change --> BotService
  PrAutoFixService -- CI failure, review --> Children
  BotService --> Inbox[Bot inbox] -->|one turn at a time| Home
  BotService -- bot.* events --> Renderer
```

### 5.4 Lifecycle hooks, mapped to code

| Moment | Where it hooks | What happens |
| --- | --- | --- |
| Boot, restore | `whenSessionsKnown`, then `BotService.open` | Reconcile children that are gone, inbox items claimed but not settled, overdue timers and decisions; nothing dispatches until reconciliation ends. |
| Home created or resumed | `startLocalMcpServers` (purpose `bot`), `sessionGuidance` | Bot tools, role guide, current profile and checkpoint. Record `botTools` version. |
| Child created | `SpawnedChats.start` with the Bot starter | Brief and commitment in the first prompt, worktree, autonomy per 4.3, child tools. |
| User message in Home | session send path, observed by `BotRuntime` | User turns go first; a stop or scope change applies before the next background delivery. |
| Child report, ask, gate | child tools; `SessionInteractions` requests | Persist in the inbox; permission requests classified; questions to Bot; gated requests to Needs You. |
| Child turn ends without a report | session event observer, `transcriptEnding` | Inbox item "ended without a report" with the reply tail; never treated as done. |
| PR and CI change | `PrAutoFixService` callback | Update PR record and evidence; wake Home only on ready-to-merge, merged, closed or a fix loop that stopped. |
| Timer due | inbox timer | One timer for the earliest due item. |
| Home turn ends | observer | Deliver the next inbox batch if any; otherwise nothing. No continuation prompt. |
| Before a Bot tool runs | `botTools` handler | Caller must be the active Home segment at the current generation; target must be an owned child; settings revisions checked; re-checked after every await. |
| Switch, revoke, shutdown | `homeSwitch`, `BotService.close` | Invalidate old authority before awaiting cleanup; keep inbox and decisions. |

Provider-native hooks are not installed. Claude's existing PreToolUse hook is
the only native enforcement point and is already wired.

### 5.5 Home switch

1. **Prepare.** Validate harness, account, model, effort and tool support with
   the live catalog and `HarnessLimits`. Never call the outgoing model.
2. **Checkpoint.** Set `pendingSettings`; keep capturing inbox items; build the
   handoff from `BotRecord`: profile, open commitments with criteria and
   evidence state, live children, PR heads, pending decisions, the last 10
   visible Home exchanges from history, next actions.
3. **Candidate.** Open a new purpose-`bot` session that has no authority yet
   (tools refuse until committed). Re-check generation after every await.
4. **Commit.** In one store write: new segment active, generation + 1, settings
   confirmed. Then interrupt and release the old segment.
5. **Continue.** Deliver the checkpoint with queued user messages first, then
   the inbox. One "switched" timeline entry.

A same-harness change is `session.updateSettings` on the active segment; the
pending value shows until `session.model_update_applied` arrives, and a failure
keeps the confirmed value.

### 5.6 Wire contracts

Commands (each carries `requestId`; replays return the first reply, as in
`sidecar/src/projects/bridge.ts`):

| Command | Reply |
| --- | --- |
| `bot.snapshot` | `bot.snapshot` with `botId`, profile, home, delegation, budget, decisions, active commitments' summaries, `seq` |
| `bot.activity.list { cursor?, filter? }` | `bot.activity.page { rows, nextCursor }` |
| `bot.activity.read { commitmentId }` | `bot.activity.detail` |
| `bot.files.list { cursor? }` | `bot.files.page` |
| `bot.profile.update { expectedRevision, name?, personality?, appearance?, reset? }` | `bot.result` |
| `bot.instructions.update { expectedRevision, text }` | `bot.result` (conflict returns the current text and revision) |
| `bot.home.updateSettings { expectedGeneration, expectedRevision, changes }` | `bot.home.settings { state: 'pending' or 'applied' or 'failed', confirmed, reason? }` |
| `bot.delegation.update`, `bot.budget.update`, `bot.rules.update` | `bot.result` |
| `bot.pause`, `bot.resume`, `bot.commitment.cancel`, `bot.commitment.pause`, `bot.commitment.resume` | `bot.result` |
| `bot.decision.settle { decisionId, choices }` | `bot.result` |

Events: `bot.changed { seq, ... }` for snapshot fields,
`bot.activityChanged { seq, row }`, `bot.profileChanged { seq, profile }`.
A client that sees a gap in `seq` asks for `bot.snapshot`. The renderer
validates every payload with the wire schemas.

Activity row: `{ commitmentId, title, sourceKind, status, label, preview,
changedAt, revision, actions, outputs }`. `label` maps status for display;
only `verified` maps to Completed. Files row: `{ ref, title, type, version,
commitmentId, createdAt, available }`.

### 5.7 Tool contracts

Rules for every Bot tool, so the model gets crisp answers and cannot misfire:

- **Stable references only.** Commitments are `c_…`, children `chat_…` (the
  child's `appSessionId`), decisions `d_…`. Titles are never targets.
- **Typed inputs, small outputs.** Inputs are Zod objects with enums, not free
  text commands. Every result is a short JSON object with the fields the next
  call needs, plus `next` when there is an obvious next step. No transcript
  dumps: `chat_read` returns the last reply's last 4,000 characters, the open
  question word for word, and the settings block.
- **One idempotency key per effect.** `chat_start`, `chat_message`,
  `item_finish` and `ask_user` take `key` (the model may pass any short
  string); the store maps `(commitmentId, key)` to the first result, so a
  retried call after a lost reply returns the same child or receipt.
- **Refusals teach.** A refusal states the rule and the fix in one sentence
  ("chat_x belongs to commitment c_2, which was cancelled; start a new
  chat"), never a stack trace.
- **Revalidate after awaits.** Caller segment and generation, target owner and
  settings revision are checked at entry and again before the effect.

| Tool | Input | Result |
| --- | --- | --- |
| `item_save` | `{ id?, title, goal, scope, criteria: [{ text, evidence: 'test' or 'ci' or 'pr' or 'review' or 'artifact' or 'answer' }], expectedRevision? }` | `{ id, revision, status }` |
| `item_list` | `{ status? }` | one line per commitment: id, title, status, children, next action, last change |
| `item_finish` | `{ id, key, claims: [{ criterionId, evidenceId }], summary }` | `{ status: 'verified' }` or `{ status: 'unverified', missing: [...], stale: [...] }` |
| `chat_start` | `{ commitmentId, key, brief, doneWhen, workspace, worktree?, route: { harness, profile?, model, effort } or 'auto', kind, depth }` | `{ chat, harness, profile, model, effort, autonomy, branch?, delivery: 'started' or 'waiting' }` |
| `chat_list` | `{ commitmentId? }` | owned chats with status (working, waiting on Bot, waiting on user, idle, failed, limited until …) |
| `chat_read` | `{ chat }` | status, open question with `questionId`, last reply tail, branch and head, settings with allowed options and how each applies (live, next turn, unavailable), PR |
| `chat_message` | `{ chat, key, text, questionId?, now? }` | `{ delivery: 'started' or 'steered' or 'queued' or 'answered' }` |
| `chat_update_settings` | `{ chat, expectedRevision, model?, effort?, autonomy?, mode? }` | per field `applied`, `pending` or `rejected` with reason, and the confirmed settings |
| `chat_stop` | `{ chat }` | `{ stopped: true }`; a user stop on the same chat blocks automatic resumption |
| `route` | `{ commitmentId, kind, depth, prefer? }` | ranked candidates and skipped logins (4.7) |
| `pr_status` | `{ pr }` | head, checks by name and conclusion at that head, review decision, unresolved threads, mergeable, owner chat |
| `watch_set` | `{ commitmentId, kind: 'pr' or 'time', pr?, chat?, at?, reason }` | `{ watchId }`; one PR watch per commitment and PR |
| `watch_cancel` | `{ watchId }` | `{ cancelled: true }` |
| `ask_user` | `{ key, items: [{ commitmentId, question, options, recommendation }] }` | `{ decisionId }`; the answer arrives as an inbox item |
| `verify_run` | `{ commitmentId, workspace, command, timeoutSeconds? }` | `{ evidenceId, exitCode, head, dirty, tail }` |

Child tools: `report { status: 'working' or 'done' or 'blocked' or
'needs-input', summary, evidence?: [{ kind, ref }], next }`, `ask { question,
options? }` (answered by Bot) and `request_gate { action, command?, reason }`
(answered by the user).

### 5.8 Polling and signal

Bot's turns are only as good as what wakes them. The rule: Node watches,
compares and summarises; a model turn starts only for a change Bot can act on.

**What is polled, and by whom.**

| Source | Mechanism | Cadence |
| --- | --- | --- |
| Children | Session events already in the sidecar (turn ended, question, permission, failure, limit). No polling. | event |
| Pull requests | `PrAutoFixService`, one watch per PR, already deduplicating seen checks, comments, reviews and threads per head. Bot never runs a second poller; `ProjectWakeQueue`'s poller is not used. | 60 s while a fix is in flight, 180 s otherwise, nothing when no watch exists |
| Quota resets | One timer at the earliest reported reset of a login Bot is waiting on. | reset time |
| Stalls | One timer at the earliest "child working with no event for 20 minutes" deadline, re-armed by events. | deadline |
| Due commitments | One timer at the earliest `nextWakeAt`. | deadline |

**Who acts on a PR change.** CI failures, review comments and merge conflicts
go to the child that owns the branch, through the existing auto-fix prompt.
Bot is told only what changes its plan: checks green at a new head (ready to
verify), ready to merge, merged or closed, the child's fix turn failed, or the
same check failed again at a new head (the child is looping). Each is one
typed `PrSignal { pr, head, kind, checks, unresolved }`.

**One digest per wake.** Inbox items coalesce into one delivery while Home is
busy or within half a second. The delivered text is a compact, typed digest
grouped by commitment, newest last, with ids:

```text
From DROIDEX, not the user. 3 updates.
c_1 Fix the auth test: chat_a reported done at 4f2c1e0; CI green at 4f2c1e0. Next: verify and finish.
c_2 Review PR 904: chat_b asks q_7 "Treat the token refresh race as in scope?" (options: yes, no).
c_3 Draft release notes: the user approved d_2 (save the brief to the Library).
```

Rules: no raw logs (the child already has them; `chat_read` and `pr_status`
fetch detail on demand); one line per commitment; superseded items collapse
(three reports from one child become its latest plus "and 2 earlier");
questions and decisions are never collapsed. An item that changes nothing
Bot can act on (a duplicate PR state, a heartbeat) settles without a turn.

## 6. Risks

| Risk | Mitigation |
| --- | --- |
| Duplicated worker-failure handling drifts from Projects | Start with start, message, gate, stop and failure-to-Home. Extract shared code only once two copies are identical. |
| Unbounded wakes starve the user or burn quota | User turns first; coalescing; budget check before each delivery; a wake that changes nothing settles without a turn. |
| Home switch races | Generation on every tool call and delivery; commit in one write; stale callbacks refused; delivery target resolved at send time. |
| Gate bypass on harnesses without callbacks | Autonomy rule 4.3; `verify_run` and `chat_update_settings` cannot raise a child above it. |
| Codex frozen tool declarations | `botTools` version on the summary; stale Home hands off. |
| Protocol drift between sidecar and renderer | Types in `packages/protocol`, Zod in the wire schemas, one commit per contract change, contract tests at the wire boundary. |
| Store corruption or growth | Atomic writes, versioned document, archive of settled commitments. |
| Bot answering a child is mistaken for consent | Answers go through the question channel or as a framed message; permissions never reach the model; Needs You settles only from a user click. |
| Unmeasurable usage on OpenCode and Devin | Unattended dispatch only with the user's unmetered grant. |
| Router picks a stale candidate | `chat_start` re-reads limits at launch and returns the fresh ranking on refusal. |
| Noisy wakes | Section 5.8: PR detail goes to the child, Bot gets typed signals and one digest. |

## 7. Implementation slices

Each slice is one reviewable pull request with one owner, a few files, and
the tests listed for it, no more. A slice may only edit the files it names;
a shared file (`SessionManager.ts`, `index.ts`, `packages/protocol/src/sessions.ts`)
has exactly one slice that owns each change to it. Every slice runs
`npm run typecheck`, `npm run sidecar:typecheck`, `npm run lint`, its focused
tests and, when docs changed, `npm run docs:check`. Nobody touches
`sidecar/regression/`. Each PR gets the GPT-6.2 Sol review that `CLAUDE.md`
requires.

### 7.1 Slices

| # | Slice | Files | After | Done when |
| --- | --- | --- | --- | --- |
| S1 | Protocol types and wire schemas | packages/protocol/src/bot.ts, packages/protocol/src/wire/bot.ts, `packages/protocol/src/sessions.ts` (purpose `bot`, `startedBy` bot, `botTools`) | none | Both typechecks pass; consumers of `SessionPurpose` and `startedBy` handle the new members (exhaustive switches). |
| S2 | Store | sidecar/src/bot/botStore.ts | S1 | Atomic versioned read and write; unknown version refused, not overwritten. |
| S3 | BotService core | sidecar/src/bot/BotService.ts | S2 | Sole writer; profile, instructions, delegation, rules and commitment edits with expected revisions; `seq`; snapshot. |
| S4 | Gate rule extraction | `sidecar/src/projects/gateApproval.ts`, `sidecar/src/projects/ProjectRuntime.ts` (call site) | none | Pure move; Projects tests unchanged and green. |
| S5 | Guidance and checkpoint text | sidecar/src/bot/botGuidance.ts, `sidecar/src/sessionGuidance.ts` | S1 | Home and child guides; user layer; checkpoint from a record. |
| S6 | Home session | `sidecar/src/SessionManager.ts`, `sidecar/src/SessionLifecycle.ts`, sidecar/src/bot/botMcpServer.ts (empty tool list) | S3, S5 | Home opens and resumes with purpose `bot`, guidance and the Bot server; ordinary session tools refused to it. |
| S7 | Home settings in place | sidecar/src/bot/homeSettings.ts | S6 | Model and effort change through `session.updateSettings`; pending until applied; failure keeps the confirmed value. |
| S8 | Home switch across harnesses | sidecar/src/bot/homeSwitch.ts | S7 | Prepare, checkpoint, candidate, single-write commit, continue. |
| S9 | Bot children launch | `sidecar/src/sidebar/spawnedChats.ts` (Bot starter), sidecar/src/bot/childTools.ts | S3, S4 | Bot starter with autonomy per 4.3, no working cap, brief framing; `report`, `ask`, `request_gate`. |
| S10 | Child permissions and Needs You | `sidecar/src/sidebar/needsYou.ts` | S9 | Non-gated asks allowed once; gated asks listed under `botId`; standing rules applied. |
| S11 | Inbox and delivery | sidecar/src/bot/botInbox.ts, sidecar/src/bot/BotRuntime.ts | S6, S9 | Claim, deliver, settle; user first; coalescing; digest; target resolved at delivery. |
| S12 | Home tools: items and chats | sidecar/src/bot/botTools.ts | S11 | `item_*`, `chat_*`, `ask_user` per 5.7 with keys and owner checks; Codex declarations. |
| S13 | Router | sidecar/src/bot/botRouter.ts | S3 | `route` per 4.7, including Droid pools and logins. |
| S14 | Budget gate | sidecar/src/bot/BotRuntime.ts (dispatch check), sidecar/src/bot/BotService.ts (budget record) | S11, S13 | Quota share pauses dispatch, one notice, resume at reset. |
| S15 | PR signals | `sidecar/src/pullRequests/PrAutoFixService.ts`, sidecar/src/bot/botTools.ts (`pr_status`, `watch_*`) | S12 | Bot-owned watches without `maxWakes`; typed `PrSignal` to Bot; no second poller. |
| S16 | Evidence and finish | sidecar/src/bot/evidence.ts | S12, S15 | `verify_run`, CI and Library evidence, `item_finish`. |
| S17 | Bridge commands and events | sidecar/src/bot/bridge.ts, `sidecar/src/index.ts` | S3, S8 | Every command in 5.6 with request replay; ordered events. |
| S18 | Activity and Files read models | sidecar/src/bot/activity.ts | S17 | One row per commitment, paging, archive. |
| S19 | Renderer client | src/features/bot/client.ts | S17 | Validated snapshot and events; `seq` gap refetches. No UI. |
| S20 | Real-harness verification | isolated profile, scratch repository | all | Section 8. |

**Parallel lanes.** S1 first. Then three lanes at once: S2 → S3; S4; S5.
After S3 and S5: S6 → S7 → S8 in one lane, S9 → S10 in another, S13 in a
third. After S11 and S12: S14, S15 → S16, and S17 → S18 → S19 can run side by
side. S20 last.

**Mapping to the Project's tasks.** "Build Bot runtime, persistence and
continuity": S1 to S8. "Build autonomous orchestration and routing": S9 to
S16. "Build Activity, Files and Customize contracts": S17 to S19. "Verify Bot
end-to-end on real harnesses": S20. Each task should run one worker per slice
(or per lane of two or three adjacent slices), not one worker for the task.

### 7.2 Tests worth writing

Each test names a contract, race or behaviour at its owner's boundary. No
snapshot tests of prompt text, no tests of mocks calling mocks, no tests that
restate a type. Prompt wording is checked by reading it in review and by the
live run.

| Slice | Test | Guards |
| --- | --- | --- |
| S1 | Wire schemas accept the sidecar's real snapshot and reject an unknown status | renderer/sidecar contract |
| S2 | A write interrupted before rename leaves the previous document readable | crash safety |
| S3 | An edit with a stale `expectedRevision` is refused and changes nothing | revision conflict |
| S3 | `botId` survives restart and is not derived from the name | identity |
| S5 | A rename replaces the previous name in the user layer (no two names) | revision replace |
| S5 | Checkpoint text excludes provider session ids and secrets | handoff leak |
| S7 | A failed effort change keeps the confirmed value; a later request is not overwritten by an earlier ack | settings race |
| S8 | A tool call from the retired segment after commit is refused | stale authority |
| S8 | A failed candidate leaves the old segment active and the inbox intact | failed replacement |
| S9 | A Bot child on Codex starts at `medium`; on Claude Code at `high`; `chat_update_settings` cannot raise it | gate visibility |
| S10 | A gated ask from a Bot child is listed under `botId` and still listed after a Home switch | approval survives switch |
| S10 | Bot's answer to a child question never settles a permission | consent boundary |
| S11 | A wake claimed before a crash is delivered again; one delivered and settled is not | at-least-once |
| S11 | A user message queued behind background items is delivered first | user priority |
| S11 | More than ten reports in a row are all delivered without a user message | no wake cap |
| S12 | `chat_start` retried with the same key returns the same child | idempotent launch |
| S12 | `chat_message` to a chat owned by another commitment or not owned by Bot is refused | ownership |
| S13 | Droid Standard blocked with `droid_core` keeps Core models eligible; with `refused` skips the login with its reset | pool fallback |
| S13 | A user pin wins over the ranking | user precedence |
| S14 | Exhausted share pauses dispatch and sends one notice per period | budget |
| S15 | A failed check reaches the owner child, and Bot receives only the typed signal | signal routing |
| S16 | Test evidence recorded at an older head is stale after a new commit | stale evidence |
| S16 | `verify_run` refuses a command the gate rule classifies as gated | gate bypass |
| S17 | A resent `requestId` returns the first reply | replay |
| S18 | Retried updates to one commitment never create a second Activity row | row identity |
| S19 | A `seq` gap triggers a snapshot request | reconnect |

Existing Projects, ReportBack and Needs You tests must stay unchanged except
where a slice names the assertion it intentionally changes.

## 8. Real-harness verification

Run in an isolated profile (seeded `HOME`, isolated `DROIDEX_USER_DATA_DIR`,
ports 4100 to 4109) against a scratch GitHub repository the user owns, never
DROIDEX itself, so no real merge or publish is possible. Drive the app through
the bridge with a small script before any UI exists. Every model prompt in a
live check goes to the cheapest eligible model unless the step tests routing.

1. Start with no setup: Home is **Bot** on the recommended harness.
2. Give the three-outcome request against a scratch repo with a failing auth
   test, an open PR to review and a release-notes task. Three commitments,
   three children on at least two harnesses, started concurrently.
3. A child asks through `ask` and through its harness's native question tool;
   Bot answers both; the child history shows "answered by the bot"; no
   approval was settled by that answer.
4. Two real gates (a protected workflow dispatch and a save outside the
   repository) arrive as one bundle. Restart the sidecar with both pending.
   Approve one, deny one; each applies once.
5. Push a fix with a failing check, then a review comment. The responsible
   child fixes both in its own branch; `verify_run` passes at the new head; CI
   evidence is for the new head.
6. One final Home message links the fix PR, the reviewed PR and the Library
   brief. Nothing merged, deployed or published.
7. Rename to Scout and set a personality while children run; restart; switch
   Home Claude Code → Codex and back; reset each field. Same `botId`,
   commitments, children (provider, model, worktree unchanged), decisions.
8. Change only Reasoning during a live Home turn: applied next turn; an
   unsupported effort is refused; nothing changes on any child.
9. Exhaust the quota share: one notice, no new dispatch, reports still
   recorded, dispatch resumes after the reset or a raised share.
10. More than ten child reports and PR updates in a row continue without a
    user nudge.
11. Replay a tool callback and an undelivered wake; kill the sidecar after a
    store write: no duplicate children, comments or rows.
12. Activity, Files and Customize through the bridge: three stable rows, an
    actionable blocker, a verified row, linked file versions, an Instructions
    revision conflict, replay across a Home switch.
13. With nothing pending, an hour of idle shows zero model calls.
14. Ordinary chats and a Project still behave as before (`npm run test:ci`,
    the Projects tests, one live Project task).

Record for every harness what was run live, what only ran in tests, and what
is unsupported.
