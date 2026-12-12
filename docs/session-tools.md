# Session tools

An ordinary chat on Droid, Claude Code, Codex, Devin or OpenCode is given
DROIDEX's in-app session tools. On Droid, Claude Code, Devin and OpenCode,
`droidex-sessions` carries them on one listener per session, beside the secret
tools. Codex receives the same tools as deferred dynamic tools in the
`droidex_sessions` namespace, with no local MCP listener. Unattended automation
runs, missions and design sessions never get it, since none of them may call
its tools, and nothing in it runs until a tool is called.

| Tool | What it does | Below High | One Always allow covers |
| --- | --- | --- | --- |
| `session_start` | Starts a sidebar chat that carries one task and reports nowhere | asks | the whole tool |
| `session_list` | Lists the sidebar's chats, most urgent first; `show` narrows it, `limit` caps it (30, at most 100) | runs | never asks |
| `session_read` | Reads one chat: its status, the approval or questions it waits on word for word with the question's id, its settings, the last 4,000 characters of its latest reply | runs | never asks |
| `session_send` | Sends one chat a message, or `answers` to the question `questionId` names | asks | that one chat |
| `session_stop` | Stops the turn one chat is running and drops its queued messages | asks | that one chat |
| `session_mark` | Settles, reopens or archives up to 20 chats | asks | that mark on exactly those chats |
| `factory_usage` | Lists each signed-in Factory account's usage windows; offered only while an extra Droid profile is signed in | runs | never asks |

Every tool runs without asking at High. Claude Code at High bypasses its
permissions entirely, so each tool checks its own refusals whatever the
approval. A call missing the input its grant is scoped by cannot be allowed
always. DROIDEX keeps a grant in memory for the chat that was given it until its
runtime closes, and never hands Claude Code a narrower grant as a rule for the
whole tool.

## Starting a chat

`session_start` starts an ordinary sidebar chat. It belongs to no project,
reports nowhere and wakes nobody; the chat that started it follows it with
`session_read` and `session_send`. Its opening brief names that chat and tells
it to write for the user and ask the user its questions. It shares the caller's
folder unless the call asks for `workspace: "worktree"`, which cuts it a
checkout of its own on a new branch; a start that fails removes that checkout.

A chat started this way cannot start one, and one chat has at most eight it
started still working, counting those starting. A started chat inherits the
caller's harness, model, reasoning effort and autonomy unless the call names
others, and never runs above the caller's autonomy. A named model is resolved
against the harness's catalog; a name that fits the caller's own model and its
hosted twin resolves to the caller's. The user's Stop on the caller cancels a
chat it is still starting.

## What the session tools read

Only an ordinary chat can call them. A mission or a design session is refused.

The window owns the sidebar. It reports each chat's title, its status and label
from the function the sidebar draws with, unread, pinned, on screen, its settle
marker, whether its pull requests are all closed, and the approval or question
it waits on. It covers every chat it has loaded for the sidebar, whatever the
view, filter or page size, and never an archived or deleted chat; an older session behind Show earlier is missing until the sidebar loads
it. The sidecar drops the caller and adds each chat's harness, folder, last
activity, queued messages and settings; and for `session_read`, the end of the
latest reply, folded from the newest 200 stored transcript events.

`session_list` puts the sidebar's Needs you group first, then Working, the rest and Settled, newest first in each;
`more` counts what `limit` cut.

## What they refuse

A target must be a chat the window just reported; otherwise the tool says only
that no sidebar chat has that id. `session_read`, `session_send` and
`session_stop` refuse a target that is not an ordinary chat, and the last two
refuse an automation run.

`session_send` is refused to a chat waiting on an approval or a plan, to one at
a higher autonomy than the caller, and past ten messages to one chat in five
minutes from any chats, because chats messaging each other in a loop would keep
it busy forever. Both chats' autonomy is read again as the message or the
answers reach the chat, and while its delivery waits to start, so lowering the
caller or raising the target during the call still refuses it. A chat waiting on its own question needs answers, one per
question in order, and answers where no question waits are refused. Answers
carry the `questionId` that `session_read` gave, and are refused when the chat
now waits on a different question, so answers written for a question the user
already settled never land on the next one.

`session_stop` is refused to a chat waiting on the user, because an interrupt
would throw away the user's decision, and to one with no turn running. It checks
DROIDEX's own record of pending approvals and questions at the moment it
interrupts, so one that arrived after the window last reported the chat stays
with the user. It is not the user's Stop.

`session_mark` reports each chat as done or refused with a reason. The window
applies the sidebar's own rules as the change lands: a chat working or waiting
on the user is neither settled nor archived, one with activity newer than the
caller saw is not settled, only a settled chat reopens, one whose pull requests
are all closed stays settled, and the chat on screen is not archived.

## Answers, permissions and delivery

Answering a question follows the managing chat's autonomy like any other send: a
card below High, none at High. The answers reach the waiting call at once, after
any words sent with them, so a failed delivery leaves the question open. The
answered chat's transcript names the chat that answered, and the window stops
showing the question. Sidebar-chat permission requests stay with the user, and
`session_read` shows them word for word.

A message to a chat running a turn reaches it as the user's Steer does: the
harness takes it in at its own next step, and one the turn cannot take waits
behind it. Until then the chat lists it as an unread steer the user can send
now. Otherwise it starts a turn, loading a released chat only while fewer than
eight are loaded. The tool never waits for the turn and reports `started`,
`steered`, `answered` or `already-answered`. The chat reads the message as from
another chat, never the user, and once taken in the window shows it as a notice
led by "Message from" and that chat's name.

## The window request

Each call sends an unbatched `sidebar.request`, for rows or for a mark with the
activity time the sidecar saw, and takes the first valid `sidebar.result` within
three seconds. The app root answers from one read of the store and the saved
sidebar preferences, so it works with the sidebar collapsed and nothing runs
between requests. When the window does not answer, during a reload say, the tool
fails rather than guess, and a failed mark says to check the sidebar. The window
neither answers nor acts in the last second before the sidecar stops waiting, so
it does not apply a change the tool already reported as failed.

## Codex

Codex declares the session and automation tools in the deferred
`droidex_sessions` and `droidex_automations` namespaces when a new thread starts.
It loads a tool when needed, calls DROIDEX's handler, and follows the same
approval and Always allow rules as Droid, Claude Code, Devin and OpenCode.
Typed and spoken turns share the thread and its tools. Codex restores the
declarations on resume, but cannot add them to a thread started before this
feature; that chat keeps working without in-app tools. Start a new Codex chat to use them.

## Known gaps

- Only the sidebar's Activity view works out Awaiting your reply and
  Uncommitted changes, so these tools call such a chat Recent and say so.
- The message loop brake and both limits on started chats live in memory and
  reset when DROIDEX restarts.
- On Droid a card appears only when Droid asks DROIDEX, and an Always allow is
  passed on to Droid, which decides whether it stops asking for the whole tool.
