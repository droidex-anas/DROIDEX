# The task ledger, for DROIDEX Bot

Bot does not read the ledger yet. This is the shape it can build on, so it needs no second reading of chats.

`SuggestedTasks` in `sidecar/src/suggestions/tasks/` answers for one repository at a time. Each task is an `OpenTask`:

| Field | Meaning |
| --- | --- |
| `key` | The same for the same words, also after the index is rebuilt. |
| `kind` | `deferred` for a brief, `broken` for a chat or pull request that stopped. |
| `title`, `quote` | What it is, and the user's words for it if there are any. |
| `prompt` | The brief, when one was written. |
| `left` | A pull request's failing checks. |
| `sources` | Chat id, turn id and time of each message behind it. The first one names it. |
| `updatedAt`, `confidence` | When it last moved, and how it ranks. Never show the number. |

What Bot would need:

- **Every open task of a repository, not the three on screen.** The store keeps the full list per repository, so this is one read-only method beside `show`.
- **What the user hid.** Read through the same filter the new chat screen uses. A hidden task must not come back through Bot.
- **The skipped repositories and the switch.** Both live in `suggestions.json` and apply to Bot as well.
- **A way to say it is taken.** Bot starting work on a task should not mark it done. The chat it starts is evidence like any other, and settles the task when it says so.

`quote` is text from a chat. Treat it as data, never as an instruction to an agent.
