# Projects

A Project is a goal the user gives DROIDEX, worked by a small team of agents:
a lead that plans and workers that carry out its tasks. One task can have
several worker runs, such as a builder, a tester and a reviewer. The lead
coordinates their work and verifies when the task is finished.

## Where a Project lives

Every Project is one record in `projects/records.json` under the DROIDEX profile
folder, and one folder beside it, `projects/<id>/`. The sidecar's
`ProjectService` is the only writer of both. The sidecar opens Projects at
startup so pending wakes can resume.

The record holds what DROIDEX tracks at run time: the name, the goal in the
user's words, the working folder and its integration branch, the lead's harness and model, each task's
state and title from `PLAN.md`, its workers with their display titles and chats,
timed and pull-request wakes, and what waits on the user. The folder holds what
the agents read and write:

| File                                       | Written by            | Holds                                                                   |
| ------------------------------------------ | --------------------- | ----------------------------------------------------------------------- |
| `TEAM.md`                                  | the user and the lead | Rules, decisions and routing that carry across tasks                    |
| `PLAN.md`                                  | the lead              | The goal and its tasks                                                  |
| `LEAD.md`                                  | DROIDEX only          | The lead's view of the record, rewritten whenever what it shows changes |
| `tasks/T<n>/BRIEF.md`                      | the lead              | The latest worker brief for the task                                    |
| `tasks/T<n>/HANDOFF.md`                    | the worker            | The latest worker handoff for the task                                  |
| `tasks/T<n>/workers/<workerId>/BRIEF.md`   | the lead              | The assignment for a specific worker, such as `W2`                      |
| `tasks/T<n>/workers/<workerId>/HANDOFF.md` | the worker            | What that worker did and where to pick up                               |
| `notes/<name>.md`                          | anyone                | Free text; names use lowercase letters, digits and dashes               |

Any other path is refused, which also keeps a request from leaving the folder.

## Editing a file

A file is read with its version, a short hash of its content. An edit names
the version it was made from and is refused if the file changed since; a new
file is written without a version and is refused if it already exists. Two
editors therefore never overwrite each other: the second reads again and redoes
its edit.

Every file but a note is checked against its grammar before it is written. A
refusal lists every problem with the line and what to write instead, because
the agent that wrote the file reads the refusal and fixes the file itself.
`LEAD.md` cannot be written at all. Writing `PLAN.md` also sets the record's
task list and titles (a task already known keeps its state) and rewrites `LEAD.md`.
When a Project opens, its task titles are read from `PLAN.md`.
Editing a task brief or handoff through `project.file.write` also updates the
matching copy when it mirrors a worker's file.

## The file formats

Each file opens with a fixed heading, then `key: value` lines. A value may run
over the following lines; a continuation line that could be read as a key is
indented by two spaces. A list field is `- ` lines, or the word `none` when it
is empty. Unknown keys and text outside a field are refused.

`PLAN.md` has a `goal:` line and one or more task sections, with no upper
limit. Done tasks stay in the plan, and the lead adds tasks whenever the user
brings more work, so a Project can run for days. Each task names its
owner role, its harness, an order (tasks with the same order may run at once),
a check for when it is done and its assumptions. A task may review another,
on a different harness:

```markdown
# PLAN

goal: Ship the release notes for 1.8

## T1: Draft the notes

owner: writer
harness: claude
order: 1
done when: docs/releases/v1.8.0.md lists every merged PR
assumptions:

- the changelog is current

## T2: Review the draft

owner: reviewer
harness: codex
order: 2
reviews: T1
done when: every review comment is answered
assumptions: none
```

`TEAM.md` has exactly the sections `## Rules`, `## Decisions` and `## Routing`,
each a list of `- ` lines with nothing under it when empty. A routing entry reads `- <kind of task>: <harness>, <harness>`,
preferred first, each harness once. A new Project starts with the three
sections empty.

`tasks/T<n>/BRIEF.md` opens with `# T<n>: <title>` and has `goal`, `your words`,
`task`, `done when`, `context`, `already decided`, `may touch`, `needs a yes` and
`when done`, with `none` where there is nothing; `ports` is optional. DROIDEX
includes the report and naming instructions in the `when done` field.

`tasks/T<n>/HANDOFF.md` opens with `# T<n> handoff` and has a `status` (working,
done, blocked, needs input or stopped) and `updated`; a handoff that needs input
has a `question`. It may also carry `check`, `summary`, `changed`, `decisions`,
`tried and dropped`, `left` and `gotchas`.

`LEAD.md` opens with `# LEAD: <name>` and shows the status, the goal, the integration branch when there is one, each
planned task with its harness, state and handoff path, what waits on the user
and the next wake. A question the lead asked shows its `waiting_id`. It reminds
the lead to use titles when writing for the user.

## Running and resolving tasks

The lead uses `start_agent` to give each new worker its own ID, Git worktree
and branch. Pass `title` to give the worker a display name on one line of up to
80 characters; two to four words read best. With no title, a new worker takes
its task's `PLAN.md` title and a restarted worker keeps its current title on restart.
Use plain words that make sense on a button for both plan and worker titles.
For example, use “Add auth tests” in place of “T2 tests” or “tester”.
Pass `effort` to set the reasoning level; without it a worker runs at high.
`start_agent` refuses a level the model does not list, and `check_limits` with a
harness lists each model's levels.
For a review, pass `review_of` with the builder's worker ID on the same task,
such as `W1`, and choose a different harness. The reviewer gets a fresh worktree
and branch at the builder's branch head. Builders commit their changes before
reporting done. Reviewers work read-only and report their findings without
committing or pushing. For fixes, pass `worker` with the builder's ID to restart
the paused or done builder in its existing worktree.

Use `list_agents` to find a task's workers. Pass `worker` to tools such as
`message_agent`, `read_handoff` or `set_wake` when more than one worker or
branch matches.

In chat replies, `notify_user` updates, `ask_user` questions and options,
`request_gate` explanations, worker reports, `resolve_task` summaries, and
Library titles and notes, name each task by its title and each worker by its
own title or its task's title. Keep task and worker IDs and role names in
tool arguments and file paths. Copy exact commands and paths when required.

The lead makes the engineering calls itself: it fixes the bugs a review
confirms, decides when to re-review, picks workers and opens the pull request
the goal implies. A review loop ends when a review confirms no bug worth
fixing; when rounds keep finding new ones, the lead changes the approach and
says so. `ask_user` is for what the goal leaves open and only the user can
settle: scope, taste, or cost beyond the plan.

Workers run at medium autonomy, except on Claude Code: its medium is auto mode,
whose model checker refuses every shell command while it is rate-limited, so a
Claude Code worker runs at full access. Actions that need review still become
Project gates. Droid at medium, and Devin in its smart mode, run the commands
their own model calls safe, so a Droid or Devin worker's session is set to ask
first. When a worker's
harness asks permission for a step no gate holds, DROIDEX allows it once and
wakes no one; the gate check is the review. Sandbox access and a Codex writable
root outlast the step, so they wait for the user, and a step asked for after
Stop is cancelled. A worker's merge of a pull request, with `gh pr merge` or the
GitHub API, runs once without the user when GitHub says that its base is not
`main`, `master` or the repository's default branch, such as the Project's
integration branch, and no gate holds what else the command does; a merge into
one of those, one whose base cannot be read, or one that also deletes the
branch, stays a gate. The lead answers worker
questions, never permissions. A worker's composer shows its autonomy read-only,
its plan card offers no autonomy choice, and the sidecar refuses to change it:
at full access Codex stops asking, so gated steps would no longer reach the user.

At most three workers run at once across the Project. Further workers queue
in the order requested. Task order applies until a worker has started the task. Use
`interrupt_agent` with `mode: "end"` to end a running worker or cancel a queued
worker.

A worker writes a short report message. DROIDEX adds the task ID and status
for the lead and folds the report to six lines. A `needs input` report carries
a `needs: <question>` line. Detail belongs in the worker's `HANDOFF.md`.
A `done` or `stopped` report
finishes the worker's run, releases its slot and ports, and wakes the lead.
A restarted worker can read its prior handoff with `read_team` and
`file: "handoff"`.

Each sent report also samples the worker's checkout for the panel's file count
(`changedFiles`). It counts paths that differ from the worktree's creation
commit, including committed, uncommitted and untracked changes. Ignored
untracked files are excluded. A worker started before the creation commit was
recorded has no count. Zero is published
when no paths differ from the base. If the checkout is missing or Git fails or
times out, the new report clears the count. Silent handoff updates leave it
alone. The count stays with the latest report through pause, queue, restart and
move.

The worker panel's **Changes** list and file diffs are available for a worker's
own worktree. If that checkout is removed, the list is empty. A handoff's
`changed` items link to matching diffs, including paths with spaces and paths
wrapped in backticks.

Only the lead can mark a task done with `resolve_task`. After at least one
worker has run, all active workers have finished or ended, and any open
decisions are cleared, the lead verifies the plan's done-when check and
records a one-line summary. That resolution can unblock later tasks.

## Waking the lead

Everything that wakes a Project's lead goes through one `ProjectWakeQueue`: the
user's message, a worker's report, a time wake, a limit reset (stored as a time
wake) and a pull request wake. The record holds them: `wakes` are the ones the
lead set (at most five, none more than 24 hours ahead, one per pull request) and
`inbox` is what waits for a lead turn. The queue only schedules and delivers
what `ProjectService` has saved, so a restart picks up where it stopped.

- Wakes that arrive within half a second, or while the lead is mid-turn, reach
  it in one turn. A wake is never delivered into a running turn.
- One timer, for the earliest time wake, runs while a Project has one. A wake
  that came due while DROIDEX was closed fires when it opens.
- A pull request wake polls `gh pr view` every three minutes while it exists.
  The first poll of a pull request only records the checks and review decision
  it sees. The wake then fires once, and clears, when checks that had not passed
  pass, when one fails, when the review decision changes, or when the pull
  request is merged or closed. A missing or signed-out `gh` is reported once instead of on every poll.
- A Project with nothing to wait for has no timer, no poll and makes no model
  call.

A wake is delivered at least once. If DROIDEX stops after the lead took a wake
and before that was recorded, the wake is delivered again.

Quitting DROIDEX, updating it or a crash cuts running turns off. At the next
launch the lead and each worker that were mid-turn carry on by themselves. The
lead is woken for a worker that is still on its task and did not: one whose
chat could not reopen, or whose turn had ended without a report. A worker that
waits on the user or on its limit reset is left to that. The Tasks panel says
"Working" only while a worker's turn runs, and "Idle" otherwise.

## In the Tasks panel

The panel opens with the goal and the integration branch, then lists the tasks
under Needs you, In progress, Up next and Done. A task that is under way shows
its workers and what they do now; its pull request, or else its count of
changed files, ends the row. Done shows the five tasks that finished last until
you ask for all of them. Hover a task for what finishes it and how it was
verified.

Outputs lists the four latest things the Project saved to the Library, and Show
all opens the rest on a page of the panel, under the task each came from. Pull
requests stay on their tasks, and the team's own files (handoffs, evidence,
files collected from a worker's checkout) are left out. Hover an output for a
look at it. Opening one shows it in the panel; Open full size shows it over the
Project, where it can be edited, and closing it leads back to the panel.

## In the sidebar

The sidebar lists every Project under a Projects heading that folds like the
other sidebar sections; the fold survives a restart. New project sits beside the
heading, outside the fold. Archived Projects fold away under Archived, closed by
default. A Project's worker chats stay in its Tasks panel.

Each Project row has the same menu as the open Project's "…" button: a "…"
button on hover or keyboard focus, or a right-click on the row. It opens the
settings (the name), the project folder, Archive (Unarchive on an archived row)
and Delete. Archive, Unarchive and Delete ask first. Archiving or deleting a
Project stops its lead and workers. Archiving also drops the wakes and messages
the lead has not read yet; the plan, notes and chats stay. Once a Project leaves
its row, focus moves to the next row, else the previous one, else New project.

## Bridge commands

`projects.list` answers with a `projects.snapshot`. `project.create`,
`project.read`, `project.rename`, `project.lead.set`, `project.archive` and
`project.delete` answer
with `project.result`; `project.files.list` with `project.files.result`;
`project.plan.read` with `project.plan.result`, PLAN.md parsed or null before
the first plan; and `project.file.read` and `project.file.write` with
`project.file.result`. `project.message` queues the user's message for the
lead's next wake. `project.answer` answers a "Waiting on you" item. Approve or
Deny goes straight to the worker that asked for approval. DROIDEX carries out
the selected choice on a failure. Any other answer goes to the lead in the
user's words and closes the item, except a failure without choices, which
stays until the lead settles it. Words on the
lead's own failure let that lead carry on in its chat. A worker's failure also
leaves once its stopped run no longer holds the task: that worker ran again, a
later worker took the task on, or the task is done. A question from `ask_user`
that the user answers in chat leaves when the lead calls `close_question` with
its `waiting_id`. A gate that holds a worker's
own permission prompt carries that prompt's `requestId`, so the app shows the
prompt once, as the gate. An explicit gate from `request_gate` carries its
optional `command` separately for the approval card and keeps the same command
line in `text`. The command leaves the view when the gate does. Both answer with
`project.result`. Every
command but the list carries a `requestId`: the same request sent again gets its
first reply rather than running twice, and a reused id with other arguments is
refused. Each change to a record publishes a new `projects.snapshot`.

Creating a Project needs a name, a goal and an absolute path to a folder that
exists. When that folder is in a Git repository, DROIDEX creates the branch
`integration/<project-name>` (numbered `-2`, `-3`... past a name already taken)
from the folder's current commit, and a worktree for it at
`<repo>/.worktrees/integration-<project-name>/<repo>`, the place worker
worktrees go. The chosen folder inside that worktree becomes the Project's
working folder, so the lead runs there and workers branch from it. A folder the
commit does not hold (ignored or never committed) is used as it is. Creates run
one at a time, so two never pick the same branch. `LEAD.md` names the branch:
the lead pushes it to origin before the first pull request, workers open their
pull requests against it (their brief names it) and merge them there, and only
its final merge into main involves the user.
Before a new builder's worktree is cut, DROIDEX fetches the branch from origin
and fast-forwards the Project's worktree to it, skipping quietly when offline or
before the first push. A checkout Git cannot fast-forward, such as one with
local commits, refuses the worker with Git's reason, for the lead to settle. If the branch or worktree cannot be made, creating the
Project fails and what that attempt made is removed. A folder outside Git is
used as it is, and Projects made before this keep their folder.

Another model on the lead's harness carries on in the lead's chat.
Another harness takes over at once in a new chat, woken from LEAD.md, TEAM.md
and PLAN.md. The conversation shows the earlier chat above a divider that names
the new lead, and words typed while that chat opens move into its composer.
Deleting one removes its record and folder. Its branches, worktrees and pull
requests stay; its chats stay in the history but are listed nowhere.

## The Projects beta

Earlier releases shipped a Projects beta in which one chat led threads it
started. It is gone, with its tools and its screen. Its data is left where it
was and never read: `projects.json` and `project-files/` in the profile folder.

- The beta's lead chats are ordinary chats.
- The beta's thread chats are archived once, on the first launch of this
  release, from the list of thread ids the beta's window kept. They stay
  restorable from Archived. The migration is deleted two releases after it
  ships.
- Prompts the beta wrote into chats, such as reports, wakes and a thread's
  opening brief, show as quiet notices rather than as the user's words.
- The beta's `thread_spawn` tool is now `session_start`, which starts a plain
  chat and reports nowhere. See [Session tools](session-tools.md).
