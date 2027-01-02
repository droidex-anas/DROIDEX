# Session tools

An ordinary chat on Droid, Claude Code, Codex, Devin or OpenCode, with or without a workspace, is given
DROIDEX's in-app session tools. On Droid, Claude Code, Devin and OpenCode,
`droidex-sessions` carries them on one listener per session, beside the secret
tools. Codex receives the same tools as deferred dynamic tools in the
`droidex_sessions` namespace, with no local MCP listener. Unattended automation
runs and design sessions never get it, since none of them may call
its tools, and nothing in it runs until a tool is called.

| Tool | What it does | Below High | One Always allow covers (except OpenCode) |
| --- | --- | --- | --- |
| `session_start` | Starts a sidebar chat for one task, optionally reporting back to the caller. A [teammate](#teammates)'s own conversation also starts jobs of itself with it | asks (runs for a teammate's own job) | the whole tool |
| `teammate_save` | Adds a new [teammate](#teammates) with `add: true`, proposes one on a card without it, or changes one on the user's request. With only its name it returns what is saved | asks for a change or `add: true`, with everything it would save (runs when it proposes or only reads) | nothing, on OpenCode too |
| `session_list` | Lists the sidebar's chats, workspace folders, saved teammates with what each is doing `now` (`teammates`, excluding the caller itself), and what the chats the caller started wait on the user for. `nestedUnder` gives the id and title of the chat one is nested under. `show` and `limit` narrow the chat list (30 chats by default, at most 100). | runs | never asks |
| `session_read` | Reads one chat: its status, the approval or questions it waits on word for word with the question's id, its settings, up to 12,000 characters (start and end) of its latest reply, and `nestedUnder` | runs | never asks |
| `session_send` | Sends one chat, or a saved teammate by its name, a message, with `images` by absolute path if any, `answers` to the question `questionId` names, or for a teammate `report_back: false` so its answer shows to the user without waking this chat. With `effort`, a chat the caller started goes on at that reasoning level, or the nearest one its model has | asks (runs for a saved teammate, its own conversation, and a teammate chat this caller started) | that one chat |
| `session_stop` | Stops the turn one chat is running and drops its queued messages | asks | that one chat |
| `session_mark` | Pins, unpins, archives or renames one chat | asks | that one mark on that one chat |
| `task_suggest` | Leaves the user a task with a full brief, shown under new chats in the repository ([suggestions](suggestions.md)). Absent where suggested tasks are off. Bot has it too, with the folder, a summary and the steps required, and where tasks are off it is there and says so. | runs | never asks |
| `task_withdraw` | Takes back a suggested task by its title | runs | never asks |
| `check_limits` | Checks sign-in, usage windows and reset times for one harness or all of them, including each signed-in Droid login, with [the model guide](model-guide.md). With a harness, it also lists that harness's models and their reasoning levels, except for Bot | runs | never asks |

Every tool runs without asking at High. Claude Code at High bypasses its
permissions entirely, so each tool checks its own refusals whatever the
approval. A call missing the input its grant is scoped by cannot be allowed
always. DROIDEX keeps a grant in memory for the chat that was given it until its
runtime closes, and never hands Claude Code a narrower grant as a rule for the
whole tool.
OpenCode's local Always allow grant covers only the exact action, not the
whole tool or every action on the same chat.

## Starting a chat

`session_start` starts an ordinary sidebar chat, not a Project. Its first
prompt names the caller and identifies the task as a message from another
chat, not authorization from the user. It inherits the caller's folder unless
`folder` gives another absolute path. From a folderless chat, use
`session_list` to get `workspaceFolders`, the folders open in the sidebar and
those its chats work in, then pass the chosen path as `folder`. You can also pass any existing absolute folder path. Omitting
`folder` from a folderless chat starts another folderless chat.
Set `worktree` to a branch name, such
as `"release-notes"`, to create a separate checkout from the repository's
HEAD. The result names the new folder and branch. A failed start removes
the checkout.

The chat sits folded under its caller in the sidebar. **Move to main list** in
its menu makes it an ordinary row. **Nest under…** puts any chat that is not
pinned under one the user picks, and is how a moved chat goes back. This is only
a place in the sidebar: it changes no reports, approvals or what a chat may do to
another.

There is one level: chats nested under a chat that is nested itself sit beside
it, and come back with it. A chat never goes under itself or one nested under it.
When its parent is archived, deleted or not listed, it goes back to its starter's
row or else the main list, and it returns with the parent. `nestChats` in
`packages/protocol` is the one rule for this, for the window and the tools.

By default the caller follows the chat with `session_read` and `session_send`.
With `report_back: true`, completed replies and failures go to the chat that
started it. Reports wait for the starter to be idle and arrive in batches of
up to five. After 30 report wakes, further reports wait for the user's next
message to the starter. Messaging the started chat directly marks it co-piloted rather than ending its
reports, and its reports note that the user also wrote there. The binding, wake
count and undelivered reports survive a restart.

A chat started this way cannot start one, except a teammate's, which can start
ordinary chats. One chat has at most eight it started
still working, counting those starting. An ordinary
started chat runs at the caller's autonomy, defaults to the same harness, and on
that harness inherits the model and reasoning effort unless specified. A named
model is resolved against the harness's catalog; a name that fits the caller's
own model and its hosted twin resolves to the caller's. The user's Stop on the
caller cancels a chat it is still starting.

### Teammates

A teammate is a saved agent: a name, a face, instructions, a model or Auto, and an
autonomy level. They live in `teammates.json` beside `chat-organization.json`. There
are none at first: the six in `sidecar/src/teammates/presets.ts` are ready-made teammates, which
`teammates.items` carries as `presets`.

A teammate has one conversation. `session_send` with its name as `sessionId` puts a
message there, opening the conversation when there is none; if it is busy, the message
waits in line and gets a turn of its own. What it says at the end of that turn goes back to the
chat that asked by itself, once, through the same store as `report_back`. With
`report_back: false` from an ordinary chat (or when a teammate is stopped for an ordinary
chat), its answer, failure or stop shows in the chat immediately without waking the chat's
agent (advancing the chat's activity time, except when stopped), survives a restart, and
goes along with the user's next message (pruned by age so idle chats do not pile up). When
`session_send` carries word for word, minus leading tags, what the user wrote last in that
chat, DROIDEX marks it as the user's own words from another chat while keeping its folder
and `session_read` note.
With `report_back: true` or omitted (and for teammate-to-teammate asks), the answer
wakes the chat that asked so work that depends on it continues by itself. When a teammate
set chats to work for that message, its answer after they are done is the one that goes
back. Work it does for others never holds an answer up. If it is stopped, fails or is
closed with DROIDEX, the chat that asked is told so. `TeammateAsks` holds what is open.
A teammate can message another teammate up to three handoffs in a row, and cannot message itself. A chat's id always wins over a name.

The teammate decides for each message whether it does the work itself or hands it to jobs of
its own, and its instructions say which it leans to: Triager and QA work alone, Reviewer
leads a team. A job is a chat its own conversation starts with `session_start` and its own
name as `teammate`, so it stays free for the next message meanwhile. Nobody else can start
one, and a job starts none: other chats and Bot write to the teammate with
`session_send`. A job always reports back, and jobs for different messages report one at a
time, so that each answer goes to the chat that asked for it. A `harness`, `profile` or
`model` given with a job holds for that task; a `model` alone runs on whichever harness
offers it, and `harness: droid` without a `profile` runs on the Droid login with the most
room. Otherwise it runs on the model the user picked, or on Auto on the best value
for its work that has room left ([the model guide](model-guide.md)). An `effort` can be
any level the model has, above or below the teammate's own; without one it runs at the
teammate's, or at medium on Auto. Codex's persistent mode is no level: naming it is like naming none.
The result has the level it runs on. `session_send` with an `effort` changes that of a job
already at work: no harness changes a running turn, so DROIDEX cuts it and the same chat goes
on at once at the new level, with all it did. Its autonomy is the user's setting too, so starting
a job and writing to a teammate never ask. Only a turn Auto-fix woke below High still
does.

Its instructions are read from the store each time its chat opens or reopens, so
an edit reaches the chats it already has; its own conversation is also told its `hello` when
set. Its conversation shows no folder, and runs in the one DROIDEX keeps for the teammate,
`teammates/<id>` under its data. Jobs and scheduled runs that name no folder run there too,
and every chat of the teammate is told the path, so its notes, checklists and scripts last
from one piece of work to the next. The folder keeps its name when the teammate gets a new
one. Its page opens the conversation with `teammateId` on `session.create`. `session_list` leaves it out, except for the
teammate itself, while `session_read` still reaches it by id, and marks a teammate's
jobs with `teammate`. Editing a teammate or what it [remembers](library-memory.md)
updates its continuing conversation. Moving it to another harness opens a new chat
under the same conversation, whose first message carries what was said before.
Removing one deletes what it remembers and its scheduled automations, stops its running
turns and ends its open asks, while leaving its chats in history and its folder on disk. A fork of its chat is
an ordinary chat.

The answer of a teammate's job waits while a chat it started is starting, working or about
to report to it, so the chat that asked hears once, at the end. For a non-teammate chat,
a reply the caller already read with `session_read` is not sent again; a teammate's report
still delivers so the user sees its bubble. What such a chat
asks the user is listed where the teammate was started. Stop in a chat that
asked a teammate ends only what that chat asked, with the jobs started for it; `session_stop`
does the same. Stop on the teammate's own page ends the reply it is writing and nothing else:
its jobs go on, each with a Stop of its own, and still report to it. Either way the next
message in line goes in.
A message from the chat that started it restarts its count of report wakes.

`teammate_save` sets its name, line, instructions, `hello`, `starters` (up to 3 ready-to-send
requests), model and `onPullRequest`, and for a new teammate can also carry tailored `habits`
(up to 6) and `questions` (up to 2).
Without `teammate`, `add: true` adds it at once when the user asked for it; without
`add: true`, an ordinary chat saves nothing and returns the whole teammate as `proposed`,
checked like a save, with `start`, `habits` and `questions`. Its autonomy is only on the
page. Any ordinary chat can call it except a turn started by Auto-fix. Bot has it too: it
asks no approval, and can add or change teammates only in turns answering the user.
Without `teammate`, Bot's call writes or updates a `proposal` card in Bot's conversation
(with Bot-only `proposal` and `chats` up to 8 checked own readable chats).

An answer to a message Bot sent with `session_send` shows in its chat by itself, under the
teammate's name. A message the user begins with the `@name` of one or more teammates there
goes to each of them and not to Bot, which hears of both sides with its next turn. A writer
agent that owns a job for Bot can also ask a teammate itself with `teammate_ask`: the answer
returns to that agent alone and wakes it, without a bubble in Bot's chat, while the job's
timeline records when it was asked and answered.

A teammate can write first. `session_send` to `Bot` puts its words in Bot's conversation,
under its name, and wakes Bot to act on them. That is how an
[automation done by a teammate](automations.md#done-by-a-teammate) tells what it found.

A teammate can also look at every new pull request (`onPullRequest`). When a chat opens
one with `gh pr create`, `NewPullRequests` writes to the teammate for that chat once the
turn ends. The answer goes back like that of a message the chat sent, and wakes the chat to
fix what is right. It writes once for each chat and pull request, and not on a draft, after
the user stops the turn, or while the chat itself waits for that teammate's answer about it.
Bot's jobs, Projects and the chats of teammates and their helpers cause none. The chat shows
who was asked and what came of it. One that cannot be asked says why in the chat.

## What the session tools read

Only an ordinary chat and Bot itself can call them. A design session
is refused, and so is an agent Bot started.

Bot gets the same server with other tools (`createBotSessionsMcpServer`). It has
`session_list`, `session_read`, `session_send`, `session_stop` and `session_mark`
for every sidebar chat whatever that chat's autonomy, `check_limits`,
`teammate_save` and the secret tools, and no call asks. Its `session_start` is on its own server, with
the accounts and folders the user gave it; its agents start with `chat_start`.
There `worktree` takes a `branch` name and an optional `from`, the branch to
start at, fetched from origin first. The repository's hooks do not run while the
checkout is made, as for the agents of its jobs. Its secret cards show where those of agents outside
DROIDEX do, under Bot's name, since no window lists Bot's own chat, and end
with its turn when the user stops it; each `secret_run` names its folder. Bot
can read, message, stop and mark the user's Design sessions too, which other
chats cannot. A chat Bot messages tells Bot when it next stops.
These are Bot's alone:

| Tool | What it does |
| --- | --- |
| `session_history` | Reads what the user and the agent said in one chat, a page at a time from the newest |
| `session_search` | Finds up to 25 chats by the words in their messages, archived ones too, with the lines that match |
| `session_archived` | Lists the chats the user archived. `session_read` and `session_history` read them |
| `session_restore` | Puts an archived chat back in the sidebar |
| `worktree_list` | Lists a repository's Git worktrees, whether each one's commits are in the main branch, and why one cannot be removed |
| `worktree_remove` | Removes one that loses nothing. Its branch stays and its chats move to the main checkout |

`worktree_remove` checks again right before it deletes. It leaves a worktree
alone that is locked, has uncommitted changes, commits on no branch or ignored
files that are not build output, is in use, or belongs to a Project or to an
agent Bot started.

The sidecar answers every call from its own state, so the tools work the same
with the window closed. Its chats are the ones DROIDEX ran, except side chats,
Project chats and those the user archived or deleted; a Droid CLI session it
only found on disk is not one of them. How the user organizes them, a title of
their own, a pin, a place under another chat, archived or deleted, is the sidecar's too, kept in
`chat-organization.json` beside the history index with the folders open in the
sidebar; a window shows it and sends the user's changes. Hiding a chat stops
its PR watches. The first time a window connects after an upgrade, it hands over the organization older builds kept in the
window, once.

Each chat's status comes from the sidecar's own record: the approval, question
or secret it waits on, a running turn, a plan waiting, held reports, a failed or
interrupted turn, and otherwise Recent. Unread and settled are the window's
view of a chat and are not tracked here. The sidecar drops the caller and adds
each chat's harness, folder, last activity, queued messages and settings; and
for `session_read`, up to 12,000 characters (start and end) of the latest reply, folded from the newest 200
stored transcript events.

`session_list` puts Needs you first (an approval, a question, a plan, held
reports, a failed or interrupted turn), then Working, then the rest, newest
first in each; `more` counts what `limit` cut.

## Needs You

An approval or a question from a chat that another chat started is listed in
the starter's Needs You, below its conversation, with the asking chat's name
(which opens it), what it asks and when. The starter's sidebar row counts them.
Only the user answers there: Approve or Deny, or the question's choices and
their own words. The answer goes straight to the asking chat, as if given in
it, and the item leaves the list. A plan approved there runs at High autonomy,
as its own card's Implement does by default. A refused answer, such as one the chat
already took, stays listed with the reason.

The sidecar keeps the list in `needs-you.sqlite` beside the history index, so it
survives a restart. An item from before a restart no longer has a turn waiting
on it; approving or answering it sends the asking chat the question and the
user's answer as their own message, while Deny, or Dismiss on a question, clears
it and sends nothing, so a chat that is gone or cannot open never pins the list.
An item leaves the list when it is answered, here or in the
asking chat, when it is cancelled or its chat closes, when the asking chat asks
again or the user writes in it after a restart, and when either chat is archived
or deleted. A chat asks nothing in Needs You once either chat is archived, and a
question with nothing to answer is left to its own chat. An edit's approval
shows the change it would make.
Project chats keep their gates in the Project's own Needs you list.

`session_list` hands the starter its own items under `needsYou`, to read: the
asking chat, when, and the approval or the questions word for word. The
starter's model cannot settle them and should tell the user what matters.

## What they refuse

A target must be a chat the sidebar shows; otherwise the tool says only that no
sidebar chat has that id. `session_read`, `session_send` and
`session_stop` refuse a target that is not an ordinary chat, and the last two
refuse an automation run.

`session_send` is refused to a chat waiting on an approval or a plan, to one
started by another chat while it waits on the user in Needs You, including what
it asked before a restart (only the user approves or answers it), to one at a higher autonomy than the caller, and past
20 messages between one pair of chats in five minutes, because chats messaging
each other in a loop would keep it busy forever. Both chats' autonomy is read
again as the message or the answers reach the chat, and while its delivery waits
to start, so lowering the caller or raising the target during the call still
refuses it. A chat waiting on its own question needs answers, one per
question in order, and answers where no question waits are refused. Answers
carry the `questionId` that `session_read` gave, and are refused when the chat
now waits on a different question, so answers written for a question the user
already settled never land on the next one.

`session_stop` is refused to a chat waiting on the user, because an interrupt
would throw away the user's decision, and to one with no turn running. It is not
the user's Stop.

`session_mark` archives a chat only when it is idle, not waiting on the user
(nor holding or listing a Needs You item) and not on the user's screen; the user restores it from Settings. Pinning,
unpinning and renaming work on any sidebar chat. Like a send, a mark is refused for a chat
above the caller's autonomy.

## Answers, permissions and delivery

Answering a question follows the managing chat's autonomy like any other send (a
card below High, none at High), except for a saved teammate's conversation or a
teammate chat the caller started. The answers reach the waiting call at once, after
any words sent with them, so a failed delivery leaves the question open. The
answered chat's transcript names the chat that answered, and the window stops
showing the question. Sidebar-chat permission requests stay with the user, and
`session_read` shows them word for word. A question from a chat the caller
started is the user's to answer in Needs You, not the caller's.

A message to a chat running a turn reaches it as the user's Steer does: the
harness takes it in at its own next step, and one the turn cannot take waits
behind it. Until then the chat lists it as an unread steer the user can send
now. Otherwise it starts a turn, loading a released chat only while fewer than
eight are loaded. The tool never waits for the turn and reports `started`,
`steered`, `waiting`, `answered` or `already-answered`. The chat reads the message as from
another chat, never the user, and once taken in the window shows it as a notice
led by "Message from" and that chat's name.

A message from the user's Bot (`sidecar/src/sidebar/botMessage.ts`), its first one
in a chat it opened included, says so in its first line, and the window shows it
as a text from the Bot, as it does what the Bot writes to the agents of its jobs.
That line also tells the agent to follow Bot as it would
the user: change files, commit, push its branch, open pull requests. A merge or
push to the default branch, a deploy, publishing, spending, sending something to
others and deleting what Git cannot bring back still need the user's own words.
Bot passes those on in `userSaid`: DROIDEX looks for them in what the user wrote
to Bot or chose on its cards, never in what they pasted or attached. It sends
nothing when they are not there, and otherwise quotes the newest such message
whole on the first line, with its time and what it answered. Bot's own text
starts below, so nothing in it can pass for the user's. No approval changes
hands: a step that asks in the window still asks.

`images` are PNG, JPEG, GIF or WebP files of at most 40 MB. The chat opens each
where it is, so one moved or deleted later no longer shows. An agent outside
DROIDEX cannot send any.

## Codex

Codex declares the session and automation tools in the deferred
`droidex_sessions` and `droidex_automations` namespaces when a new thread starts.
It loads a tool when needed, calls DROIDEX's handler, and follows the same
approval rules as the other harnesses and the Always allow scopes above.
Typed and spoken turns share the thread and its tools. Codex restores the
declarations on resume, but cannot add them to a thread started before this
feature; that chat keeps working without in-app tools. Start a new Codex chat to use them.

## What a chat is told about its tools

Every chat reads one short guide, written by `toolGuide.ts` from the DROIDEX
servers the chat was given. It names each server, what it is for, and a few rules
for using them, such as starting a sidebar chat rather than a subagent. A server
that is switched off is not in the guide, and `droidex-simulator` is in it only on a Mac
whose Xcode has simulators ([the iOS Simulator](architecture.md#the-ios-simulator)).

The guide is the same on every harness, and a harness needs no code of its own
for it beyond passing `systemPromptAppend` to its model:

- Claude Code and Codex get it with their instructions each time the chat opens.
- Droid keeps it in the chat's saved prompt, where a new guide replaces the old one.
- Devin and OpenCode have no system prompt to add to, so it goes in the
  conversation once, and again after a compaction. When a chat opens again with
  other tools, it is given the new list and told that it replaces the earlier
  one, or that no DROIDEX tools are left. Both report a compaction to DROIDEX:
  OpenCode with ACP's `compaction_update`, Devin with `_cognition.ai/compaction`.

Project chats have their `droidex-project` tools in view from the start, described
for their role. Other DROIDEX tools wait until the model looks them up.

### Servers that do not start

The window names these in a "Didn't start" notice:

- Claude Code, Codex and Droid: servers the harness says failed. Claude Code
  reports them as each turn opens. Droid can report one between turns, and the
  notice then waits for the next turn. One that fails before DROIDEX starts
  listening to Droid may be missed.
- Devin and OpenCode: servers DROIDEX had to leave out, because the harness does
  not take their kind or their name was already used. The guide leaves them out
  too. Neither harness says which server failed to connect afterwards.

None of these stops an ordinary chat from opening. A Project or Bot chat does not
open without its own server. No chat opens when one of DROIDEX's own local
listeners cannot start (`SessionToolServers.ts`), except on Codex, which has none.

## Switching MCP servers off

Settings > MCP servers reads Claude Code, Codex, OpenCode and Droid configuration
files, Devin's `mcp list` metadata and DROIDEX's local tool definitions. Opening
the page never starts a chat or a server that runs from a command. It asks the
remote shared servers whether they let DROIDEX in. Opening it again for the same
folder shows the last result; Refresh asks them and the connectors again. Chats
and the composer use an answer for ten minutes, or for 15 seconds when a server
failed or did not answer.
Account, plugin and managed servers available only in a live chat can be absent.

Each switch in `mcp-switches.json` names the consuming harness, the owner
(DROIDEX, shared or native), the server and its project and plugin when applicable.
A shared server comes from Droid's settings and is given to every harness that can
use its kind ([connectors](connectors.md#servers-from-droids-settings)). The top
switch covers all the places that load that definition and any other verified
matches for its connection. Only the sidecar compares connection details. Matching labels alone never link two switches.
Switching leaves harness configuration files unchanged. Add and Remove are
separate actions. Remove applies only to user-defined Droid servers. A shared
server that turned DROIDEX away offers Sign in, which connects it for every
harness. The details of every added remote server without a connector also offer
a sign-in for Droid alone.

A server that is off does not start in a DROIDEX chat, and the model gets none
of its tools, its name or its instructions:

| Harness | How a chat goes without a server |
| --- | --- |
| Claude Code | `deniedMcpServers` in the chat's settings, by exact server name. Another server at the same address, such as one from a plugin or the account, is separate and can still load |
| Codex | `enabled: false` in the thread's config; `features.apps` for the ChatGPT apps |
| Droid | a settings file of DROIDEX's own, passed for the one session |
| OpenCode | a disabled entry in the config passed to its server |
| Devin | a config folder of DROIDEX's own that links to the user's and has its own copy of the servers file. Servers from a project's `.mcp.json` or `.devin` files have no switch |

DROIDEX leaves its own servers and the [connectors](connectors.md) out itself. A Canvas chat keeps Canvas, a Project
its Project tools and Bot its whole set. Without the Library a chat gets no
memory header, and without Canvas no design system note.

A change applies to new chats. The page counts open chats still using their
old servers. A project's server only counts chats in that folder or below it.
Restart schedules them to reopen with their history on the next typed or spoken
turn. They stay in the count until they reopen. Codex keeps
DROIDEX's original tool declarations on resume, so changing these tools only
affects new Codex chats and does not schedule a restart.

Each harness implements one contract, `HarnessMcp` in `providers/mcpListing.ts`:
how to list its servers, what a chat is sent of one at its start, and which kinds
of shared server it takes. `providers/mcpHarnesses.ts` holds them, and the switches,
the totals and the page work from that alone. DROIDEX leaves its own and the
shared servers out before a harness is given any, so a new harness, or one that
speaks ACP, only leaves out what it loads by itself: the servers in
`mcpSwitches.offFor(kind)`. One it cannot leave out it lists with the reason,
and the page then shows that in place of a switch.

The token figures estimate what a server adds before the model asks for a
tool. A + marks missing sizes independently for the current and previous totals.
The baseline excludes servers already disabled in the harness.

[Skills](skills.md) are switched off per chat in the same way.

## Known gaps

- Unread, settled and the Activity view's other marks live in the window, so
  these tools call such a chat Recent and say so.
- The five-minute message limit and the count of eight working or pending
  starts reset on restart.
- On Droid a card appears only when Droid asks DROIDEX, and an Always allow is
  passed on to Droid, which decides whether it stops asking for the whole tool.
