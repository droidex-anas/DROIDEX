# Projects

A Project is a goal the user gives DROIDEX, worked by a small team of agents:
a lead that plans and several workers that each carry one task. This release
holds the part every later step builds on: the Project record, its folder and
the grammar of each file in it. Nothing runs a lead or a worker yet, and there
is no Projects screen until a later release adds one. Today a Project is
created, read and edited only through the sidecar bridge.

## Where a Project lives

Every Project is one record in `projects/records.json` under the DROIDEX profile
folder, and one folder beside it, `projects/<id>/`. The sidecar's
`ProjectService` is the only writer of both, and opens them on the first
Projects command rather than at startup.

The record holds what DROIDEX tracks at run time: the name, the goal in the
user's words, the working folder, the lead's harness and model, each task's
state and worker chat, timed and pull-request wakes, and what waits on the
user. The folder holds what the agents read and write:

| File | Written by | Holds |
| --- | --- | --- |
| `TEAM.md` | the user and the lead | Rules, decisions and routing that carry across tasks |
| `PLAN.md` | the lead | The goal and two to six tasks |
| `LEAD.md` | DROIDEX only | The lead's view of the record, rewritten whenever what it shows changes |
| `tasks/T<n>/BRIEF.md` | the lead | Everything a worker needs to start its task |
| `tasks/T<n>/HANDOFF.md` | the worker | Where the task stands, for whoever picks it up |
| `notes/<name>.md` | anyone | Free text; names use lowercase letters, digits and dashes |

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
task list (a task already known keeps its state) and rewrites `LEAD.md`.

## The file formats

Each file opens with a fixed heading, then `key: value` lines. A value may run
over the following lines; a continuation line that could be read as a key is
indented by two spaces. A list field is `- ` lines, or the word `none` when it
is empty. Unknown keys and text outside a field are refused.

`PLAN.md` has a `goal:` line and two to six task sections. Each task names its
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
`when done`, with `none` where there is nothing; `ports` is optional.

`tasks/T<n>/HANDOFF.md` opens with `# T<n> handoff` and has a `status` (working,
done, blocked, needs input or stopped) and `updated`; a handoff that needs input
has a `question`. It may also carry `check`, `summary`, `changed`, `decisions`,
`tried and dropped`, `left` and `gotchas`.

`LEAD.md` opens with `# LEAD: <name>` and shows the status, the goal, each
planned task with its harness, state and handoff path, what waits on the user
and the next wake.

## Worker reports

A worker ends its task with a report of at most six lines. The first reads its
task id and one of `done`, `blocked`, `needs input` or `stopped`, such as
`T2 done`. A `needs input` report carries a `needs: <question>` line. A report
naming another task, or longer than six lines, is refused with what to change,
and detail belongs in the task's `HANDOFF.md`.

## Bridge commands

`projects.list` answers with a `projects.snapshot`. `project.create`,
`project.read`, `project.rename`, `project.archive` and `project.delete` answer
with `project.result`; `project.files.list` with `project.files.result`; and
`project.file.read` and `project.file.write` with `project.file.result`. Every
command but the list carries a `requestId`: the same request sent again gets its
first reply rather than running twice, and a reused id with other arguments is
refused. Each change to a record publishes a new `projects.snapshot`.

Creating a Project needs a name, a goal and an absolute path to a folder that
exists. Deleting one removes its record and folder; chats are never deleted.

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
