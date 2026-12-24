# Suggestions

DROIDEX can suggest what to type next in an open chat, and which unfinished work to go back to on the new chat screen. A suggestion only fills the composer. Nothing is sent until the user sends it, and no suggestion answers an approval, a merge, a deploy or a Needs you card.

The user's choices live in Settings > Suggestions and are kept by the sidecar in `suggestions.json` in the user data folder, because turning one off stops its work and not only its display. A file that cannot be read turns suggestions off.

## Prompt predictions

After a reply, the empty composer shows what the user might send next as its placeholder.

- **Tab** puts it in the draft. **Escape** dismisses it. Every other key does what it always does, Shift+Tab and arrow-key history included, and an open menu keeps Tab for itself.
- It is announced to screen readers as the field's placeholder.
- It is never part of the transcript, chat history or search.

`sidecar/src/suggestions/Suggestions.ts` decides when to ask. A harness makes one guess per answered turn, and only while the chat is on screen in the laptop's window, its composer is empty, it is not a Project and no voice conversation covers it. A guess is dropped as soon as a new turn starts, a draft begins, the chat leaves the screen or the switch goes off, even when it is still on its way. Nothing is asked per keystroke; the composer only reports when a draft begins and ends.

Each guess is made from the open chat alone. No memories are added, no writing style is stored, and a guess that would need a fact the user has not given is not made.

| Harness | How | Cost |
| --- | --- | --- |
| Claude Code | The Agent SDK's `promptSuggestions`, which sends `prompt_suggestion` after a turn's result. DROIDEX switches it for each open chat through `CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION`, the only part Claude Code reads again after launch. | A request on the user's Claude account. Claude Code skips it on a chat's first turn, in plan mode, after an API error and near the plan's limit. |
| Codex | app-server `thread/sample` on the turn that just ended, at low effort, cancelled with `thread/sample/cancel`. | A request on the user's Codex account, mostly cached input. |
| Droid, Devin, OpenCode | No support in the harness. A Claude Code or Codex model the user picks in Settings can guess for them; it is off until then. | A request on that model's account for each answered turn: about 1,200 tokens with Haiku 5.5, about 7,500 with GPT-6 Luna, most of them Codex's own. |

`thread/sample` is undocumented and needs Codex 0.164 or newer. DROIDEX does not raise its own minimum for it: an older Codex says it does not know the call, and that chat is not asked again until it is reopened.

The picked model is asked once, without tools and without leaving a chat behind (`Suggestions.guessFor`). It is sent the start of the last prompt the user typed and the end of the reply to it, never the rest of the chat. Nothing is sent from a skipped repository, or when either text looks like it holds a credential.

## Suggested tasks

The ledger finds work the user's own chats left open in a repository, across every harness and worktree. It uses no model and makes no network request. It shows at most three tasks and prefers none to a doubtful one.

What counts as open:

| Kind | Where it comes from |
| --- | --- |
| Deferred, promised, blocked | Explicit words in a message, such as "later", "we still need to" or an agent's "Not done" list. Quotes, code blocks and anything that looks like a credential are ignored. |
| Unfinished plan | The last todo snapshot of a chat, when some steps are done and the agent did not say it finished. |
| Broken | A chat whose last turn failed, and an open pull request a chat follows whose checks failed while Auto-fix is off. A turn the user stopped does not count. |

Later messages in any chat of the repository, and its commits and merge titles, then settle each piece. A piece is finished only on words that say so. When someone came back to it and did not say how it went, the task is hidden. "Never mind" drops it, and a chat that broke off is dropped once the user goes on with it in another chat. The user's words count for more than an agent's, and a task fades as it gets older and with each new chat the user opens on something else.

Only chats DROIDEX ran for the user name tasks. Project workers, chats opened by other chats and chats hidden from the sidebar do not, but what they say can still show that something was finished.

### On the new chat screen

A new chat in a folder shows the tasks of its repository as quiet lines resting on the composer, lined up with the folder strip below them. The composer and the starter tiles stay where they are; the heading makes room. A window too short for the heading and three lines shows two or one.

- A line is the task's title. Hovering or focusing it opens a card that says why it is open and since when, with the words it rests on.
- Pressing it fills the composer with a prompt to edit: the goal, those words, what is done and left, and the chats behind it. Nothing is sent.
- The cross at its end, shown on hover and focus, hides the task for good. The line keeps its place with an Undo until the pointer and the keyboard have left the list, and Settings can restore it later.
- Lines never change while the pointer or the keyboard is on them (`useStill`). What was found last is kept in the window's storage (`taskStorage.ts`), so a launch shows it in its first frame.

### Where it runs

1. `SuggestedTasks.ts` asks for a repository's tasks when the new chat screen opens on it, and when a turn ends in a repository already read since launch. There is no timer. The last result shows at once and the fresh one replaces it.
2. `TaskLedger.ts` runs in the search worker over the messages already in `session-search.sqlite`. What each chat says is kept there in `chat_task_signals` and read again only when the chat changed. A long reading pauses so a search can go first.
3. `reconcileTasks.ts` pairs what was left open with what was finished.

History can take days to index, so an early result may miss older chats.

### How good it is

`npm run suggestions:replay` goes back to each time the user opened a new chat in the last 45 days (`-- --days 30` for another span) and asks the real ledger what it would have shown then. Every message, plan, error and commit from later on is withheld, and used only to see what became of the suggestions. It reads the history without being able to change it, runs on this computer, and prints counts only.

- **Asked for next** looks at the prompt that opened the new chat, and **asked for within a week** at every prompt in the week after, once that week is over. Both look for the task's own words, or for the user going on with a chat that broke off. The same wish in other words is missed, and a prompt that names the task only to turn it down counts.
- **May have been finished** uses looser words than the ledger does. It is there to be checked by hand, not a verdict.
- Failing pull request checks are left out, because how they stood then is not recorded. Titles, and which chats belong to a Project or another chat, are as they are now, and an archived chat counts as if it were still in the sidebar. A message counts from when it began, and an automation's first run counts as a chat the user opened.

Run it before and after changing what counts as open, and prefer the change that suggests less.

### What is kept

Everything in the search index can be rebuilt. What the user hid cannot, so `suggested-tasks.sqlite` in the user data folder holds it. A hidden task is matched by its words, so it stays hidden after the index is rebuilt. New versions of that file only add to its list of migrations.

Skipping a repository, or turning the feature off, stops the reading. A skipped repository is not read by [memory's learning pass](library-memory.md) either. Clearing the data forgets every task found and every one hidden. The chats stay, so work still open in them is found again the next time they are read. Each of these also moves `tasksForgottenAt` in the settings, and a window drops a copy from before it, also when it was closed at the time.
