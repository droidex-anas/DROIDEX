# Local Projects

A project is one conversation that can run others. Its main chat and the threads
it starts are normal top-level sessions, not harness subagents: each keeps its
own history, settings, transcript and runtime identity, and each can be opened,
steered and reviewed like any other chat.

## How a project runs

**What is kept.** `projects.json` is the project's memory: who started whom,
each thread's latest reply, messages waiting to be delivered, threads waiting
to start, the brief, the lead's to-dos, holds and unread flags. A thread's reply
is saved before its report is sent, so a report can be missed but never lost.
Every conversation also keeps its own full transcript.

**Who is in charge.** The lead owns the goal and the plan and is the one chat
that talks to the user. Every thread belongs to the chat that started it;
threads can start their own, up to three levels below the lead. The lead
controls every thread in the project; any other thread controls only its own.
Threads inherit their owner's autonomy and can never exceed it. Messages from
the lead or direct owner are instructions within that ceiling; reports remain
data. Permission prompts wake the lead and show an approval state. The lead can
use `thread_approve` only for an action its own autonomy permits without asking.
Requests beyond that authority require one question to the user; no approval
changes a sandbox or raises autonomy.

**How a report reaches the lead.** When a thread finishes, its report goes to
its owner. If the owner is in a turn, the report is steered into that turn; if
it is idle, the report starts a new turn. A steered report settles when handed
to the provider. A definitive refusal returns it to the inbox for another try,
including when the user stopped the lead meanwhile; it waits until the user
continues the lead. An unconfirmed outcome stays settled and is never replayed.

**Unread is the safety net.** A new reply marks its thread unread until the
lead reads it (`thread_read`), a turn starts with that reply's report, or the
provider confirms consumption of that reply's steer. An uncertain withdrawal
or an older report's acknowledgement never clears a newer reply. If a report
is handed over just as the lead's turn is stopped, the thread stays unread.
After a restart or compaction, the lead calls `project_read` first and reads
the unread threads. After a stop it can also use `thread_list`; every wake lists
unread threads apart from the reports themselves. Being unread does not wake
anyone by itself. Resume lifts the hold before queuing an unread reminder
when no message is already waiting for the lead and the inbox has room. With
no unread replies, an idle lead gets a coordination wake instead. A full inbox
can skip the unread reminder and never blocks Resume. Wakes list at most 20
unread thread titles and count the rest; every unread thread remains discoverable
through `thread_list`.

**What wakes the lead.** A report, a thread's question or approval request, a
thread's failure or rate limit, a due to-do, the last working thread going idle
(with how it ended), a message from the user, and Resume. Nothing else: reading,
listing, planning and waiting never start a turn. A held project delivers nothing
until it resumes. Nested failures also notify the project lead. Rate-limited
threads show the provider's reset time when known and need `thread_send` after
that time. An idle team with unfinished plan work gets a durable wake after a restart.

**Runtime slots.** Starting and restoring threads automatically shares
**20 runtimes**, counting ones still starting. Threads waiting to resume go
before newly queued threads, and queued threads start in the order they were
queued. Delivery admission rotates fairly between projects of the same priority.
At most two worker deliveries start turns at once; sleeping leads have
a separate lane and wake before new worker starts. Steering into a running turn
needs no slot. A runtime idle for 30 minutes is released to save memory (only
the three most recent idle ones may stay that long). A message to its thread
brings it back with its conversation intact. Chats the user starts are never
capped.
Lead wakes may exceed the automatic limit so workers waiting for answers cannot
deadlock the project. Worker resumes and queued spawns still honor the limit.

**Stop and Pause.** Stop on the lead stops only the lead; workers continue and
their reports wait until the user sends the lead a message or explicitly
resumes. Starting another thread never releases that Stop. Hold project (or
`project_pause`) interrupts active work and records which turns it interrupted.
`project_resume` continues those turns and drains retained reports; previously
stopped threads stay stopped. A delivery loop above `max(60, 3 × threads)` in
five minutes holds the project with a message naming the cause.
A late Stop receipt does not mark a thread stopped if a newer turn has opened.

**After a restart.** DROIDEX loads the transcripts first. Waiting messages and
queued threads are kept. A queued thread keeps its initial task until its first
turn starts. A thread cut off mid-turn gets one "continue" from DROIDEX unless
it was explicitly stopped or a message for it is already waiting. Finished
threads whose runtimes were idle receive no continuation, and finished projects
stay done. Interrupted work is recorded even when startup finds the project
held, and continues only after Resume. An explicit thread Stop remains durable
across restarts until another turn starts.
An in-flight delivery that held only reports leaves identified, durable replies
unread. Reports without a reply identity or retained reply text return to the
pending queue, including failed, stopped and empty turns. Any other in-flight
delivery holds the project for review, and Resume discards it.
A ledger that cannot be read is reported and left untouched.

| Tool | Changes now | Later effect |
| --- | --- | --- |
| `thread_spawn` | Records task, thread and checkout; starts when admitted | Queues for capacity; below High needs approval |
| `thread_send` | Sends instructions with `steer`, `interrupt` or `queue` | Returns the outcome and state after: steered, started, resumed, queued with position, held or interrupt |
| `thread_answer` | Answers the current `questionId`, one answer per question | Refuses stale questions; never reopens completion |
| `thread_approve` | Allows once or denies a controlled pending request within the caller’s autonomy | Returns state after; optional note queues instructions; held projects must resume first |
| `project_pause` | Lead only: holds new work and interrupts active threads, leaving the caller running | Returns interrupted ids; records their work for Resume |
| `project_resume` | Lead only: resumes the project and drains retained reports | Returns ids queued to continue work interrupted by Pause; uncertain deliveries need user review in Projects |
| `project_guide` | Returns the full lead playbook | Read at the start and after compaction |
| `project_read` | Reads workspace `memory`, team `notes`, brief, `planFile` and the PLAN.md text, to-dos, unread/relevant threads and `sharedFolder` | First call of a project and after restart or compaction; starts no work; clears no unread reports |
| `thread_list` | Reads threads, unread, runtime load and to-dos | Starts no work |
| `thread_read` | Reads replies and `handoffFile`, and durably clears unread; `full: true` reads the latest settled final reply from its transcript | Starts no work; ordinary reads keep bounded ledger previews |
| `thread_configure` | Sets autonomy or queued launch settings | Running model/effort changes wait for settlement |
| `thread_stop` | Interrupts and drops queued messages; cancels queued starts | A late refusal cannot restore messages withdrawn by this Stop |
| `project_brief` | Saves the agreed `brief` and optional project `title` (brief ≤2,000 characters); a first call creates the project | Starts no work |
| `project_done` | Records outcome after work is handled | Refuses with unread reports, open to-dos, failed/approval-waiting threads, pending messages and active work; new work reopens it |
| `todo_add` | Saves a follow-up: `after`, `inMinutes` or absolute ISO `at` | Due after the next report, including failure/interruption, or the reminder time; first trigger wins |
| `todo_done` | Removes follow-up and pending reminder | A handed-off reminder may still arrive |
| `note_add` | Any conversation of the project: adds one fact to the team notes | Handed to every thread that starts afterwards; refuses a repeat or a full list |
| `note_remove` | Lead only: removes a team note by id | Later threads no longer receive it |
| `memory_add` | Lead only: keeps one evidenced fact about the workspace | Handed to the lead and threads of every later project there; refuses a repeat or a full list |
| `memory_remove` | Lead only: removes a memory entry by id | Later projects no longer receive it |

Projects ships in beta. The Projects view says so under its title, with links to
the app's own feedback and bug report (the dialog `/feedback` and `/bug` open)
and to the maker's account on X. A one-time spotlight beside the sidebar's
Projects entry introduces the feature once the first-run welcome card is gone;
it is one of the sidebar's announcements (`src/lib/sidebarCards.ts`, id
`projects-beta`).

## The lead's instructions

A project started from Projects opens its main chat with the user's goal and
nothing else, so the transcript reads the same in DROIDEX and in the harness's
own CLI. How to lead is appended to that one session's system prompt
(`PROJECT_LEAD_INSTRUCTIONS`), on top of the harness's default prompt. Droid
takes it as the session's `systemPrompt` setting (the `droid` preset with an
`append`) when the session is created, and keeps it with the session through
resumes and compactions. Claude Code takes it as its preset's `append` and Codex
as developer instructions, both given again on every resume. It describes a
role rather than a procedure: the lead answers for the goal delivered finished,
and its threads do the work. It says to start from what is remembered about the
workspace and the user; to ask every question that would change what gets
built, including how much checking the user wants (review rounds per task, a
full QA pass or not, and whether the lead or each builder runs the review
loops); to choose the model for each job, with what engineers broadly find
each family good at; to run every task through build, review, fix and review
again until a review finds nothing; to clean up worktrees and branches before
finishing; what to keep in memory; and how to speak to the user: the answer
first, owned, with what was verified kept apart from what was not. The
mechanics stay in `project_guide`. Threads and ordinary chats never receive the
instructions. A Claude Code or Codex chat that becomes a main chat by starting
its first thread receives the instructions the next time its session is opened;
a Droid chat that does keeps working from the tool descriptions and
`project_guide`, because Droid fixes a session's system prompt when it is
created.

A Droid lead runs without Droid's own to-do tool, `TodoWrite`. The project plan
is its list, and Droid adds a model round to every turn that ends with to-do
items open, which a lead waiting on its threads always has.

## Starting threads

A chat on Droid, Claude Code, Codex, Devin or OpenCode is given DROIDEX's
in-app session tools. Droid, Claude Code, Devin and OpenCode receive the
`droidex-sessions` MCP server; Codex receives the same tools as deferred dynamic
tools in `droidex_sessions`. Twenty run a
project: `thread_spawn`, `thread_send`, `thread_list`, `thread_read`,
`thread_configure`, `thread_stop`, `thread_answer`, `thread_approve`,
`project_guide`, `project_read`, `project_pause`, `project_resume`, `project_brief`,
`project_done`, `todo_add`, `todo_done`, `note_add`, `note_remove`,
`memory_add` and `memory_remove`.
The other five are the [session tools](session-tools.md) for the chats in the
user's sidebar. A Codex chat started before these tools were added resumes
without them because Codex cannot add dynamic tools to an existing thread;
start a new Codex chat to use them. Asking a chat to run work in parallel is
enough; it has the tools to start the work itself.

The project's new-chat composer uses the same harness picker as an ordinary
chat. A thread inherits its owner's provider unless `thread_spawn` explicitly
selects another one, including `provider: 'devin'` or `provider: 'opencode'`.
Devin reads the key saved by `devin auth login`; OpenCode uses the CLI's own
sign-in, and an authentication failure directs the user to `opencode auth login`.
Both receive in-app MCP tools over session-owned loopback HTTP endpoints when
the provider advertises HTTP MCP support.

`thread_spawn` takes a required `reportBack`. With `true` it starts a thread,
which reports back to the chat that started it. That chat becomes a project's
main chat once `thread_spawn` records its first thread or `project_brief` sets
its first title or brief, and a spawn that fails leaves no project behind. A
side chat cannot become one: closing it deletes it, so it would leave its
threads nothing to report to. With `false` it
starts an ordinary sidebar chat that belongs to no project, reports nowhere and
wakes nobody; [Session tools](session-tools.md) describes that kind.

Session-tool approval cards show a human action title and a short detail; a
spawn names the thread and the first line of its task, rather than its full brief.
Starting a thread asks the user unless the chat runs at High, and one "Always
allow" covers only the kind of chat it was given for. The other thread tools
never ask: they read, retune or move text between conversations DROIDEX already
owns, and none of them can put a thread past the autonomy of the chat that
started it. The thread tools reach only the caller's own project: its main chat
reaches every thread, and a thread reaches only the threads it started.

A thread inherits the folder, harness, model, reasoning effort and autonomy of
the chat that started it unless the call names others, and it never runs with
more autonomy than that chat. A named model is resolved against the catalog the
composer offers, because a harness handed an id it does not know answers nothing
instead of failing. A harness can carry one model twice, such as the hosted
`glm-5.3-flash` beside the user's own key for it as `custom:glm-5.3-flash`, so a
name that fits both resolves to the model the chat is already running, and a
name that fits several others is refused with their ids rather than guessed. A
harness whose catalog DROIDEX has not read yet takes the name as given.

DROIDEX isolates threads on its own. When another thread of the project is
working in the same checkout, starting or queued there, or waiting on a question
it asked there, the next one gets its own worktree at
`<repo>/.worktrees/thread-<name>/<repo>` on a `thread/<name>` branch. When
nobody asked for that worktree and the checkout cannot carry one, such as a
folder that is not a Git repository with a commit, the thread shares the
checkout instead. `thread_spawn` can override this with `workspace`, name the
`branch` and `base`, or put a review thread in the checkout of a settled thread
with `workspaceOf`, so it reads the work where it was done.

**Projects** lists every local project as one row that answers what a person
asks before opening it: whether it is working or waiting and how long it has
worked, its name and goal, and the threads working on it. Active projects and finished ones sit under **Active**
and **Done**, and a project waiting on the user comes first with the question
in one line and **Review** to answer it. With nothing active, the page explains
a project in a small drawing of a lead and its threads, three stages and a few
starting goals, under one **Start a project**. Opening a row opens the
conversation that leads it with its Agents panel already beside it, and a thread
on the row opens that thread's chat. Every chat of a project carries the
project's bar: **Projects** to go back, the project's name as a menu of the
other projects, where it stands with its work time, **Hold** or **Resume**, and
a tab for each conversation open in it. The lead's tab is always there; a
thread's tab closes, **+** opens a thread that is not open yet, and **Agents**
shows or hides the Agents panel.

**Work time** counts only the stretches in which the lead or any thread is
mid-turn and not stopped on an approval or a question, so idle days and time
waiting on the user never count. The bar's clock ticks each second while the
project works and stands still otherwise. The sidecar keeps the running stretch
in memory and saves it once it settles, so time while the app was closed is
never counted.

**New project** opens the new-chat screen in project mode: the same composer,
with its folder, worktree, harness, model and autonomy, whose first message
starts the project's main chat instead of an ordinary one. With no folder at
hand it takes the latest workspace, and starting goals under the composer fill
it with the beginning of a brief. A project starts at full autonomy unless the
user picks another level in the composer, because the lead's threads can never
exceed the lead's own.
On Codex the orb starts one by voice: its main chat opens on a turn that asks
for the goal, and the conversation opens on that chat. A project shows its main
chat's current name, so one started by voice is named from what was said.

## A thread's questions reach the chat that started it

When a thread asks its harness's own question, the one a person clicks an answer
to, DROIDEX routes it to the chat that started the thread, options intact, and
wakes that chat. That chat answers with `thread_answer`'s `answers`, one per
question, which reach the waiting call at once instead of queueing behind the
question; instruction sends are refused while the thread waits. The answers
name the question by the `questionId` its wake and `thread_read` give, and are
refused when the thread now waits on another question. The user can still
answer inside the thread, and whichever answer comes first wins. A held project
retains questions until it resumes.

Permission requests remain visible in the thread and wake the project lead.
An `approval` state carries the pending request id and summary in `thread_list`,
`thread_read` and `project_read`. The lead or direct owner can allow once or deny
with `thread_approve` only within its own autonomy, after any project hold is
resumed. The result names the state after; an optional note queues instructions.
When the action needs more authority, the lead asks the user one question so the
user can decide the request in the thread.

## Steering a thread

`thread_send` reaches a working thread the way the user's Steer does: the
harness takes the message at its next step inside the running turn, with its
own steer on Droid, Claude Code and Codex alike. OpenCode and Devin cannot
currently accept a mid-turn steer, so DROIDEX sends those messages right after
that turn.
`delivery: 'interrupt'` is Send now: DROIDEX
stops the running turn and the message runs next. `delivery: 'queue'` waits for
the turn to end. A stopped or idle thread queues the message through the
project's queue and waits for a runtime slot when capacity is full. When a
working thread's turn ends or is
stopped while the message is on its way, the send is refused rather than
starting a new turn a Stop meant to end, and the chat reads the thread and
sends again. The tool says whether the message was steered, started, resumed,
queued, held or interrupted,
with its queue position and wait reason when queued. A queued result means it has not
started yet. Continue a stopped or queued thread with `thread_send` instead of
spawning another. A spawn still creates a thread when its title matches a
stopped, idle or queued one, but names that existing thread and suggests
continuing it; title matching ignores case and a trailing number or `(retry)`.

## Recovering the project and keeping follow-ups

After the first `project_read` on compaction or restart, `thread_list` returns
controlled threads that are working, queued, waiting, failed, unread or still
owe a report. The remaining
threads are counted in one line; pass `all: true` to list them too. Each row
includes its full id, title, owner id, state, wait reason, a one-line preview of
up to 120 characters of its latest reply and its queued message count. It also
returns runtime load (`live`: in use, running or starting, including reserved
opens and resumes; `limit`: automatic runtime limit) and the lead's open to-dos. A main chat
reaches all other threads in its project; a thread lists only its direct children.
`thread_read` returns the same wait reason and runtime load with the full reply
readout and clears unread only after saving succeeds. A failed save returns an
error and keeps the thread unread. Neither tool starts or resumes a runtime,
even when capacity is full, a thread is stopped or the project is held.

Every thread-id argument accepts the full id or a unique prefix of at least
eight characters within that scope, including `workspaceOf` and
`todo_add.after`. An ambiguous prefix fails with the matching titles and full
ids. Runtime calls and returned ids use the canonical `appSessionId`.

The lead records follow-ups with `todo_add({ text, after?, inMinutes?, at? })`, then
removes a handled follow-up with `todo_done({ id })`. A project holds at most 40
open to-dos; text is 1–400 characters. `after` marks it due when that thread
next reports, including failure or interruption. `inMinutes` is an integer from
1 to 1440; `at` accepts a future ISO timestamp with timezone for reminders days
away. Choose one time field. Both persist an absolute due time, so DROIDEX rearms
the reminder after a restart once session history is ready. If `after` and a
time are present, the first trigger makes it due. With neither, it stays in the
open list until handled.

Every wake lists the open to-dos in its own section before the thread reports,
due ones first and marked `[DUE]`. A timed reminder uses the same delivery path
as a report: a busy lead receives it when that path can deliver, a held project
waits for Resume, and a full inbox retains
the due reminder until room opens. Each reminder queues once; it remains due
until `todo_done` removes it. Removing a to-do also drops its pending reminder;
a reminder already handed over may still arrive. Use these follow-ups instead
of polling `thread_read` in a loop. Reports may arrive during the lead's turn.

The project snapshot exposes open to-dos, runtime load, thread state (including
`queued`) and wait reasons for the Agents panel. Queued starts show their
position (for example, **Queued · 2nd**); runtime-slot waits show **Waiting for a
slot · 1st**. Cancelling a queued spawn removes its thread and releases its
reserved checkout. `thread_configure` updates its settings while queued. During opening it refuses
changes with a retry message; configure it again once it has started.

## The brief and PLAN.md

The main chat records the agreement with `project_brief`. Its optional `brief`
(at most 2,000 characters) is the agreed goal, scope, out of scope, done
criteria and authority; its optional `title` is a few words for the goal and
names the project and its main chat in place of the opening prompt. A call must
carry at least one of them. A chat that is not a project yet becomes one with
its first `project_brief`, so it can agree the work first and then start
threads. The tool starts no work.

The lead keeps the plan itself in `PLAN.md` in the project's shared folder,
using its ordinary file tools. `project_read` returns `sharedFolder`, the
absolute `planFile` path, and the file's text as `plan` when it exists, `null`
when it does not. A plan longer than 6,000 characters stops there, with a
`[The plan continues; read the rest in <path>]` marker. It also returns the
brief, open to-dos, unread reports and relevant threads, the team notes and
the workspace's memory, without changing anything. The lead calls it first in a
project and after restart or compaction, keeps `PLAN.md` current as work
settles, and reads `project_guide` at the start and after compaction.

Once the goal is achieved, the main chat calls `project_done` with what the
project achieved. It refuses with every outstanding item: unread reports, open
to-dos, failed or approval-waiting threads, pending messages and active work.
Projects then shows it as done, with that outcome and how long the project
worked. Any work after that reopens it: a new thread (including a queued one),
a message to a thread, or a thread starting a turn. A changed brief reopens it
too. Answering a historical question does not reopen it. A project records when
it started; one from before that shows its main chat's start.

## The Agents panel

The chat's utility panel has an **Agents** tab, narrower than the other tools
and resized on its own. It opens with the project's name, the heading the lead
gave the goal, and how long the project has worked. A paused project says that
work and messages are kept and offers Resume; a stopped lead says that the team
keeps working while its reports wait. Below come the project's agents in two
groups that fold: **Working**, every conversation that is at work, queued,
waiting or asking, and **Recent**, the ones at rest. The lead is not listed; its tab always stays in the project's bar. A row at rest is one line, its name, its harness and how long ago it
moved; a row in Working adds a line saying what for. The states come from the
signals the sidebar reads, a pending approval or question, the session phase and
the chat's activity digest, so the panel never claims something the app cannot
back up. The goal's full text and PLAN.md are not shown here; the Projects page
keeps the overview to the project's state, brief and threads.

The panel opens itself when the chat on screen gets its first thread. After
that it stays the way the user left it, across reloads and other chats.
A running or settled thread opens as a tab of the project's bar, its own chat
with the ordinary composer and Stop, and the Agents panel stays beside it. A
queued thread has no chat yet, so its row shows its task in the panel. In the
chat, the threads a turn started render as one card, **Started N agents**,
with a row for each: its name and what it is doing, staying visible after the
turn folds; a row opens that thread. A project's chat
reads like a group chat: a thread's report, question or message arrives as that
thread speaking, with its harness's mark as its face and its name and what it
did over the bubble, never in the user's bubble or the main chat's own prose.
What agents say to each other stays folded to two lines until opened, so the
lead's prose is what the user reads; a thread that needs a decision arrives
open. An approval notice shows `<agent> · asked for approval` with the command
in code face. A short single-line one has no fold. Three or more
approval exchanges in a row leave their latest exchange in view and fold the
ones before it into one line, **N approval requests**. Only a request the lead
decided with `thread_approve` counts, so an unanswered request, or one the lead
took to the user, stays in view. A thread's opening task and a message from a chat outside the
project fold the same way. Folded and open are one bubble in the chat's reading
type: opening it grows the bubble in place and holds the
clicked row still. The lead's own project calls read as what it did, by the
thread's name (**Messaged** Port the client, **Set the goal** Port the client;
`projectToolLabels.ts`), and the prompt rail names who reported for a report
instead of the notice it was wrapped in. While the main
chat waits with its turn ended and threads of its own working, its last reply
says **Waiting for N agents** beside Copy and Fork, naming them on hover. A
chat started with `reportBack` false gets the same row as a sidebar chat rather
than a project thread, and opening it opens that chat in the main pane.

Opening a thread does not stop its siblings. The user's Stop on a thread
interrupts that thread and drops its queued messages, and cancels a thread it
is still starting, taking back any worktree already cut for it.

## Team notes and memory

Agents in a project share what they work out, so the tenth thread does not
repeat the first one's hour. Both stores are short lists of one-line facts in
Markdown files DROIDEX owns, outside every repository; a person can read, edit
and delete from them, and one fact is one line that starts with `- `.

- **Team notes** belong to one project: `NOTES.md` in its shared folder, at
  most 6,000 characters. Any conversation of the project adds one with
  `note_add` (how to run or read the tests, a set-up step, a trap, how the user
  wants work done); only the lead removes one, with `note_remove`. Each note
  records the thread that wrote it and the date.
- **Memory** belongs to a workspace and outlasts its projects:
  `<userData>/project-files/memory/<hash>.md`, at most 3,000 characters, with
  the workspace's path as the file's heading. A repository and all of its
  worktrees share one memory. Only a project's lead writes it, with
  `memory_add`, which takes the fact and the evidence for it, and removes from
  it with `memory_remove`. The lead is told to store nothing by default and to
  keep a fact only when it is evidenced, will matter after the project, is
  costly to find again and is not already in the repository's own instructions;
  never progress, session summaries, one-off environment failures or secrets.

Neither is left to be looked up. `project_read` returns `notes`, `memory` and
`memoryFile` to the lead, and every thread's opening brief carries both lists
as they stood when it started, marked as recorded facts rather than
instructions. A fact is at most 300 characters and is flattened to one line. A
repeat is refused, and so is an addition to a full list, so the lists stay
small enough to hand to everyone. A project without a workspace folder has
notes but no memory.

## Reports

Work is handed over in files, not in reports. Every project has a shared folder,
`<userData>/project-files/<projectId>`, outside any repository. Each thread is
given one handoff file there, `<title>-<id>.md`, and told to keep it current:
what it found or changed, the evidence, its branch, commits and checks, and what
is still open. Its report is about ten lines: the conclusion and what was or was
not changed, the few findings that matter with numbers, and honest caveats. A
lead passes work between threads by naming those files, so findings never travel
through its own context.

A settled turn of a thread reports to the chat that started it however it ended:
its final primary reply, the error that failed it, that it was stopped, or that
it ended without a reply. The report ends with `Handoff file: <path>` once the
thread has written one. A reply of up to 1,200 characters is reported whole. A
longer one is never cut off: DROIDEX files it whole beside the handoff, one
file per reply. The file's name joins the handoff file's stem, `.reply-`, the
first eight characters of the reply id, and `.md`. The report carries its
opening, its length and that path. This also covers a thread whose sandbox
cannot write to the shared folder, which is told to give its handoff as its
reply.
Thinking and tool output never enter a report. `thread_read` gives that chat the
rest: `handoffFile`, the thread's latest replies, up to their first 8,192
characters each, the
question it is waiting on and what it is running as, so the chat can look again
after a compaction or before deciding a piece of work is done. It returns the latest
reply alone unless asked for more. `full: true` reads the latest settled final
reply from the transcript without truncation. DROIDEX keeps up to ten replies
for each of the eight settled threads
whose conversations moved most recently; an older thread keeps only its final
reply, and its whole conversation stays in its own transcript. A turn that ends
without a reply never erases the last real one, and the main chat's own replies
are not kept, because they go to the user.

`thread_configure` retunes a thread's model, reasoning effort and autonomy in
place, for the same reason a person reaches for the composer's own controls: a
quick back-and-forth does not need the effort the original work did. Its
autonomy stays at most that of the chat that started the thread, and applies at
once. A new model or effort is handed over and applies once the thread's
current turn ends, because that turn may be waiting on the chat that asked; a
change that fails is reported in the thread's own chat. The wake stays
a push, because a report is what the chat that started the thread acts on and
pulling one costs a whole extra turn. The lead reads the full settled reply before accepting work and reports
only what matters to the user.

Reports use the project delivery path and may reach a lead mid-turn. No model
polls or stays running to wait for another model. The lead may approve only
within its own authority; anything beyond that needs the user. A question can be
answered by another chat: a thread's by the chat that started it, and any sidebar
chat's by a chat that sends it answers with `session_send`.

## Holds and limits

**Holding a project** stops new automatic deliveries and launches. An explicit
Pause also interrupts active work, records what it interrupted and leaves a
tool caller's own turn running. Stop or failure of the lead leaves workers
running; reports wait until the user continues the lead or resumes the project.
Closing the lead also stops coordination while workers continue. Delivery failures, uncertain claims, a
question at a full inbox and persistence failures also hold it. A delivery loop
above `max(60, 3 × threads)` in five minutes holds the project with an actionable
message. Otherwise, threads can report as often as they settle.

A thread's report that finds the inbox full does not hold the project. It waits
on the thread and queues as soon as a delivery makes room; a newer report from
the same thread replaces it.

A project runs as many threads as its work needs, and there is no limit on the
number of projects. What keeps one from running away is the limit of three
levels of threads below the main chat, the approval a spawn needs below High,
and that hold on threads talking in circles. A project queues at most 64
messages, counting the ones a delivery has claimed. At most two worker delivery turns run at once across all projects; sleeping
leads have a separate lane and wake before new worker starts. Ordinary
interactive sends keep their existing behaviour. A delivered turn stopped on a question for its owner,
or on a permission request only the user can answer, runs nothing and does not
count while it waits. Once answered it carries on, so for a while the count can
pass two. A child agent's request counts as its parent's, so a parent that keeps
working while its child waits can also let one more turn run.

Threads share their owner's workspace unless the spawn asks for a worktree, or
DROIDEX gives one its own because another thread is already working in that
checkout. A thread's worktree outlives the thread: it holds that work on its own
branch, and removing it is the user's call, from the app's Worktrees settings.
Merging those branches back is the user's call too: DROIDEX opens the branch, it
does not integrate it. DROIDEX must remain running; it cannot wake a sleeping
computer.

## Not implemented

Automatic integration of thread branches and per-thread diff attribution are
not part of Projects yet. Review still uses the ordinary conversation and workspace
facilities; a shared checkout does not establish which agent authored each file
change.

## Delivery and recovery

The project ledger is local `projects.json` under the DROIDEX user-data
directory. Writes use an atomic replacement and private file permissions. No
count bounds the ledger, so replies are what keeps it in check: past 6 MiB, the
threads whose conversations moved longest ago, in any project, give up their
earlier replies and then their final one. `thread_read` on a thread that lost
its final reply this way says so and points to `full: true` to read the latest
settled reply from its transcript. A ledger that still passed 8 MiB would be
refused, and every project held. Membership is persisted before a new session
receives its first task.

The wake queue writes its claim before dispatch. A steered update settles when
`session.steer(text)` is called. A definitive `false` restores the batch under
the same project's ownership, even after lead Stop or project Pause. Only an
explicit `thread_stop` withdrawal cancels recovery for that target, including
if it has since continued. Restored updates wait for recipient availability;
updates to a stopped lead wait for the user to continue it. An `unconfirmed`
outcome stays settled and is never replayed.
Restoration preserves the inbox limit. A refused report that finds it full waits
as its thread's `owedReport`; a question stays on its waiting ask, and an approval
stays on its pending permission request. Refill queues these updates once room
opens. Due reminders likewise retain their to-do until it can queue again.
Confirmed consumption clears unread only for the reply that report carries;
an uncertain or missing acknowledgement leaves it unread.
An idle owner's scheduled turn keeps its existing receipt:
**Accepted** means the provider acknowledged its prompt. Its concurrency slot stays
held until that turn settles, except while the turn waits on a question routed
to the chat that started it, or on the user's permission: it runs nothing then,
and holding the slot could keep that chat from ever being woken to answer, or
stop every other project's reports until the user comes back. Busy targets retain messages and
retry from lifecycle availability or runtime capacity events, not a timer.
Messages arriving during admission stay queued independently of that claim.

Automatic worker opens and resumes share a limit of 20, including opens still
in flight; lead wakes may exceed it to keep coordination moving.
Queued spawns keep their original task, checkout reservation and
position in the ledger; checkout instructions are added only when launching.
Workspace-free launches omit `cwd`; launch persistence failures hold only the
affected project.
They start when capacity opens, after resumes that can be admitted. A resume
blocked by its own project's delivery does not hold up other projects' spawns.
That project's spawns wait until its delivery claim clears and its pending
resumes go first, including resumes parked on busy or capacity markers.
Projects take turns admitting deliveries, so one project's backlog cannot
starve another project. Reports and due reminders can steer into a busy owner's
turn without starting a competing turn. Stop waits for admissions; steered
handoffs settle without waiting for provider acknowledgement. An unread reply
remains discoverable through `thread_list` and the next wake when consumption
is unconfirmed. Definitive refusals retain delivery independently of unread.
Interrupted threads receive one restart continuation only when they
have no instruction already queued, including when the inbox is full.

A report refused before handoff or definitively refused by the provider returns
to pending or its thread's owed report. A scheduled turn whose outcome is unknown
holds the project for review. A withdrawal before dispatch, by Stop, a hold or a question its thread stopped
asking, returns messages to the queue, less the withdrawn question. After a
restart, reports in a sending claim with an identified, durable reply are
dropped: their replies remain unread. Reports without a reply identity or
retained reply text return to pending and remain in compact `thread_list` until
delivered. Other claims caught mid-flight hold the project; the others carry
on, delivering what the restart left queued once session
history has loaded. No delivery goes out before that, because until
then a thread reads as an unknown session. Projects shows a held project as
**On hold**; Resume is in the project bar and the Agents panel. Resuming
discards an uncertain claim **without resending it**; automatic replay could
duplicate work and is deliberately forbidden.

Stop on the lead leaves workers running and retains reports until the user
continues the lead or resumes the project. A new spawn never clears that Stop.
Closing the lead also stops coordination while workers continue. Project Pause interrupts active work and
retains its ids; Resume continues only that work and drains reports. A hold
from an uncertain delivery needs explicit review in Projects before Resume
discards the claim without replay. Spawns already underway when the user
presses Stop are canceled, including the first spawn of an ordinary chat.

Malformed ledgers fail visibly and are left untouched. String `owedReport`
values load as `{ text }`; saves use that object shape, optionally with a reply
identity. A ledger without `todos` loads with an empty list; a thread without
`queuedSpawn` has no queued launch. A ledger entry that still carries the
removed `plan` or `lastStepId` fields has any plan in it filed to `PLAN.md` on
load when no `PLAN.md` exists yet.
If a to-do's `after` thread has left the project, only that link is removed; the
note and any time trigger remain.

## Ownership in code

`ProjectService` owns project membership, briefs, holds and tool authority.
`ProjectInbox` owns refusal recovery, retained reports and questions, restart
continuations, approval notices and idle wakes; interruption identities
discovered while held live in the ledger.
`ThreadLaunches` owns queued launch order and binding and reuses a bound provider
for the original task after restart. `ProjectReads` owns snapshots, transcript
reads and reply-specific unread acknowledgement. Stored steer message ids keep
mid-turn instructions inside their turn when a transcript is replayed.
`ProjectTodos` owns durable
follow-ups and their next-due timer; `ProjectHolds` owns hold generations and the
pause/resume interruption race. `ProjectWorkClock` owns each project's work time. `ProjectTurns` reads each settled turn of a project
conversation, routes a thread's question to the chat that started it and writes
the report. `ProjectFiles` owns the shared folder: the plan file, where a
thread's handoff file is, the filing of a reply too long to report, the team
notes and each workspace's memory. `ProjectActivity` keeps a bounded final reply and the last
error of a turn, opening the turn on the streaming flag or the first event the
model generates, because a reply that opened no turn would be reported as
silence. `ProjectWakeQueue` owns claims, admission, cancellation and turn slots.
`SpawnedChats` holds the two in-memory limits on chats started with `reportBack`
false. `ProjectSessions` correlates ordinary session creation and uses the
existing scheduling receipt; `SessionLifecycle` remains the only runtime owner.
There is no second session registry and no Projects SDK dependency.

Which sessions are threads is recorded in the profile's ledger, and Droid keeps
every DROIDEX profile's sessions in one shared store. A Droid thread is
therefore also tagged `droidex-project-thread` when it is created
(`tagsFor` in `DroidRuntime.ts`). History reads the tag into
`SessionSummary.projectThread`, and `SessionRegistry` lists a tagged session
only when this profile's history has a row for it, so a thread started in one
profile never appears as a chat in another. Threads on the other harnesses keep
their transcripts inside the profile and need no tag.

The renderer keeps the projects snapshot once in its app store, validated at the
bridge boundary, so the sidebar, the navigation and Projects read one copy. It
also remembers across launches which sessions the last snapshot named as threads
(`knownThreadIds`), so the chat list leaves them out when the bridge cannot
connect or this build cannot read the ledger. A
thread row reads the activity digest of the threads it shows and no other
transcript. The existing chat and composer are reused rather than reimplemented.
