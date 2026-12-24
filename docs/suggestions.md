# Suggestions

In beta. DROIDEX can suggest what to type next in an open chat, and which unfinished work to go back to on the new chat screen. A suggestion only fills the composer. Nothing is sent until the user sends it, and no suggestion answers an approval, a merge, a deploy or a Needs you card.

The user's choices live in Settings > Suggestions and are kept by the sidecar in `suggestions.json` in the user data folder, because turning one off stops its work and not only its display. A file that cannot be read turns suggestions off.

## Prompt predictions

Off until the user turns it on, because each guess is a request to a model. Suggested tasks are on from the start: they are found on this computer, without a model.

After a reply, the empty composer shows what the user might send next as its placeholder.

- **Tab** puts it in the draft. **Escape** dismisses it. Every other key does what it always does, Shift+Tab and arrow-key history included, and an open menu keeps Tab for itself.
- It is announced to screen readers as the field's placeholder.
- It is never part of the transcript, chat history or search.

`sidecar/src/suggestions/Suggestions.ts` decides when to ask. A guess is made only for a chat the user has in front of them: as its reply arrives, or as soon as they come to a chat whose last reply they have not seen. Twenty agents that finish in the background cost nothing until one is opened, and passing over chats in the sidebar costs nothing either. In front means on screen in the laptop's window, with that window neither hidden nor minimised and no voice conversation over the composer. A window left visible beside another app counts. It does not wait for the chat's own runtime, which may have been released meanwhile.

Only a turn whose prompt the user sent from a composer gets a guess. One that another chat, a schedule or Auto-fix started gets none, nor does a Project, a chat whose composer already holds a draft, or a reply from before the app started. There is at most one request per reply: a guess that was asked for stays for a user who leaves meanwhile. It goes for good as soon as a new turn starts, a draft begins, the user dismisses it or the settings for predictions change. Nothing is asked per keystroke; the composer only reports when a draft begins and ends.

A small model makes the guess, asked once, without tools, hooks or project instructions and without leaving a chat behind (`Provider.ask`). It is sent the start of the turn's prompt and the end of the reply to it, never the rest of the chat. No memories are added and no writing style is stored. Nothing is sent from a skipped repository, or when either text looks like it holds a credential.

| Chat | Automatic | Cost of a guess |
| --- | --- | --- |
| Claude Code | The newest Haiku | About 1,300 tokens on the user's Claude account |
| Codex | The newest Luna | About 7,600 tokens on the user's Codex account, most of them Codex's own |
| Droid, Devin, OpenCode | None | |

A model the user picks in Settings predicts in every chat instead, whichever harness runs it. They pick the harness and then any of its models, the user's own Droid models included. Automatic never sends a chat to a company other than the one it already runs on. The question runs in the repository's main folder with the settings a chat there has, so a project that sends its harness through a gateway of its own gets its guesses through that gateway too. Settings that only a worktree or a subfolder has are not used. A picked model of another harness runs outside the repository instead, because the repository's settings for that harness can name commands to run and the user may never have opened it there. Droid and OpenCode always run outside it.

| Picked harness | How it is asked | What still comes along |
| --- | --- | --- |
| Claude Code, Codex | As for Automatic | |
| Droid | A session in an empty folder, deleted afterwards. A guess with MiniMax costs about 1,100 tokens | Droid's introduction of itself and the user's own `~/.factory/AGENTS.md` |
| OpenCode | A session in an empty folder with an agent of its own, deleted afterwards | The user's plugins, because some of them sign in to a provider |

Devin is not offered. Its agent always has its tools and starts to use them, and adds about 22,000 tokens of its own to a question. Its one agent without tools, the summarizer, ignores the model it is given.

An empty composer after a reply is often the right answer: after small talk, or a reply that asks what only the user knows, the model is told to say nothing.

Claude Code and Codex can also predict by themselves. DROIDEX does not use that: they ask the chat's own model with the whole chat, and Claude Code stops near a plan's limit. MiniMax once claimed on the user's behalf that something was tested, when Droid's agent instructions came along with the question. Droid is now asked with DROIDEX's instruction in their place.

The instruction in `predictionPrompt.ts` asks for an order to the agent, or nothing. Asked for "the user's next message", small models also answer questions only the user can, such as whether something was tested. For Claude the rule is repeated after the reply, because Claude Code adds lines of its own to every question and Haiku forgets it otherwise. There is no reasoning setting: a larger budget did not score better, and Haiku on low effort stayed quiet even when the reply offered a step. Try any change to the instruction on made-up replies that ask such questions, and prefer the wording that stays quiet.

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

A new chat shows three lines under its composer, headed Suggested. The open tasks of its repository come first and starting prompts fill the rest, so there are always three and a late task moves nothing. `docs/design-system/components/SuggestionLines.md` has how they look.

- A line is the task's title. Its dot is blue for open work, amber for stuck work (blocked, broken or failed checks) and grey for a starting prompt. Hovering or focusing it says why it is open.
- Pressing it fills the composer with a prompt to edit: the goal, the words it rests on, what is done and left, and the chats behind it. Nothing is sent. Pressing another line replaces that prompt, unless the user has edited it.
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
