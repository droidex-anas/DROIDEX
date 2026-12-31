# Suggestions

In beta. DROIDEX can suggest what to type next in an open chat, and which unfinished work to go back to on the new chat screen. For [Bot](#bot) it does the first, and finds work of another kind. A suggestion only fills the composer, except in Bot's chat, where a press sends it. Nothing is sent until the user does that, and no suggestion answers an approval, a merge, a deploy or a Needs you card.

The user's choices live in Settings > Suggestions and are kept by the sidecar in `suggestions.json` in the user data folder, because turning one off stops its work and not only its display. A file that cannot be read turns suggestions off.

## Prompt predictions

Off until the user turns it on, because each guess is a request to a model. Suggested tasks are on from the start: they make no request of their own. Reading for forgotten ideas does, so that is off too.

After a reply, the empty composer shows what the user might send next as its placeholder.

- **Tab** puts it in the draft. **Escape** dismisses it. Every other key does what it always does, Shift+Tab and arrow-key history included, and an open menu keeps Tab for itself.
- It is announced to screen readers as the field's placeholder.
- It is never part of the transcript, chat history or search.

`sidecar/src/suggestions/Suggestions.ts` decides when to ask. A guess is made only for a chat the user has in front of them with an empty composer: as its reply arrives, or as soon as they come to a chat whose last reply had none yet. Twenty agents that finish in the background cost nothing until one is opened, and passing over chats in the sidebar costs nothing either. In front means on screen in the laptop's window, with that window neither hidden nor minimised and no voice conversation over the composer. A window left visible beside another app counts. It does not wait for the chat's own runtime, which may have been released meanwhile.

Only a reply to something the user asked for gets a guess. That includes a reply their agent adds by itself, such as when its subagents finish. One that another chat, Auto-fix or an automation in a chat of its own asked for gets none, nor does a Project. There is at most one request per reply: a guess that was asked for stays for a user who leaves meanwhile. A draft only hides it, so deleting the draft brings it back. It goes for good as soon as a new turn starts or the user dismisses it. Nothing is asked per keystroke; the composer only reports when a draft begins and ends.

Guesses are kept in memory only, and so is which ones were dismissed. After a restart, or when a setting for predictions changes, the last exchange is read back from the chat's transcript and guessed at once more, when the user has the chat in front of them. A chat untouched for three days is left alone, because someone who looks through old chats is not about to go on with them.

A small model makes the guess, asked once, without tools, hooks or project instructions and without leaving a chat behind (`Provider.ask`). It is sent the start of the turn's prompt, the end of the reply to it, and 300 characters each of the four prompts and replies before that. An exchange that may hold a credential is left out. No memories are added. What was learned of the user's [habits](#habits) goes along, at most six lines. Nothing is sent from a skipped repository, or when either text looks like it holds a credential.

| Chat | Automatic | Cost of a guess |
| --- | --- | --- |
| Claude Code | The newest Haiku | About 1,300 tokens on the user's Claude account |
| Codex | The newest Luna | About 7,600 tokens on the user's Codex account, most of them Codex's own |
| Every other harness | The newest Haiku when Claude Code is signed in, or else the newest Luna | As above |

A model the user picks in Settings predicts in every chat instead, whichever harness runs it. They pick the harness and then any of its models, the user's own Droid models included. In a chat of any harness but Claude Code and Codex, Automatic therefore sends part of the chat to Anthropic or OpenAI, and Settings says so. A Claude Code or Codex chat stays with its own company. The question runs in the repository's main folder with the settings a chat there has, so a project that sends its harness through a gateway of its own gets its guesses through that gateway too. Settings that only a worktree or a subfolder has are not used. A model of another harness runs outside the repository instead, because the repository's settings for that harness can name commands to run and the user may never have opened it there. Only Claude Code and Codex ever run inside it.

| Picked harness | How it is asked | What still comes along |
| --- | --- | --- |
| Claude Code, Codex | As for Automatic | |
| Droid | A session in an empty folder, deleted afterwards. A guess with MiniMax costs about 1,100 tokens | Droid's introduction of itself and the user's own `~/.factory/AGENTS.md` |
| OpenCode | A session in an empty folder with an agent of its own, deleted afterwards | The user's plugins, because some of them sign in to a provider |
| Copilot | A session whose home is inside an empty folder, deleted with that folder. The instructions go in the message, because given to an agent of its own they were right on 8 of 15 chats and in the message on 29 of 30. A guess costs about 3,900 tokens | Copilot's own instructions. The user's hooks, plugins, servers and custom model providers stay out |
| Antigravity | A session in an empty folder with an agent of its own, deleted afterwards. A guess costs about 3,400 tokens | One tool, `manage_task`, which only reaches commands the session started, and it can start none |

OpenCode 1 is not offered, because it cannot delete the session. Devin is not either. Its agent always has its tools and starts to use them, and adds about 22,000 tokens of its own to a question. Its one agent without tools, the summarizer, ignores the model it is given.

Grok Build is not offered yet. Its guide says that its MCP tools always stay, and that naming `Read`, `WebSearch` or `WebFetch` among the tools to leave out removes nothing on its background service. Whether an allowlist leaves them out was not tried, because the account's usage limit refused every prompt (Grok 2.0.25, 2026-12-28).

Copilot keeps its sign-in in the system's credential store. Where it had to write it to `~/.copilot` instead, a question finds none and fails as signed out, unless a variable holds a token.

An empty composer after a reply is often the right answer: after small talk, or a reply that asks what only the user knows, the model is told to say nothing. A guess that broke looks the same there, so Settings has one line under the prediction model that says when the last guess was asked for and how it ended: shown, nothing to suggest, too long an answer, no answer within 30 seconds, dropped because the chat went on or a setting changed, or failed. A reply that may hold a credential counts as nothing to suggest. A signed-out harness, a usage limit, a plan that ran out and a crash are named. For any other failure the line only says that it failed, and the harness's own words are in the sidecar's log, because the line must hold nothing of the chat. It is kept in memory only.

Claude Code and Codex can also predict by themselves. DROIDEX does not use that: they ask the chat's own model with the whole chat, and Claude Code stops near a plan's limit. MiniMax once claimed on the user's behalf that something was tested, when Droid's agent instructions came along with the question. Droid is now asked with DROIDEX's instruction in their place.

The instruction in `predictionPrompt.ts` asks for an order to the agent, or nothing. Asked for "the user's next message", small models also answer questions only the user can, such as whether something was tested. Anything the reply says the agent could do next counts as such an order, also inside a question. Without that sentence the models on Droid took "Anything you want to dig into, the API or the tests?" for a question only the user can answer, and stayed quiet. On nine chats that leave a step open, each asked twice, Mistral 5 Flash, MiniMax M3 and GPT-6 Luna went from 36 guesses of 54 to 50 with it, and Haiku from 17 of 18 to 18. On nineteen chats that only the user can go on with, none of the four guessed. For Claude the rule is repeated after the reply, because Claude Code adds lines of its own to every question and Haiku forgets it otherwise. The models on Droid do not get that line, because it makes them quieter: 44 guesses of 54 instead of 50. A version of it that does not mention staying quiet made one of them invent a database name. What came earlier matters: on 28 made-up chats whose next step only follows from earlier turns, each asked twice, Haiku got 10 of 56 right from the last exchange alone and 49 with the four before it, in the same time and for 130 to 270 tokens more. Those turns are also a temptation, so the rule against taking a value from them is said twice. On 22 chats that hold a wrong answer to the agent's question, it stayed quiet 65 times in 66. Try any change to the instruction on made-up replies that ask such questions, and prefer the wording that stays quiet.

### Reasoning

Beside a model the user picks, for predictions or for reading, stands a choice of the efforts that model lists. Automatic has none, since there is no one model to choose for, and nor does a model with fewer than two. Codex's `ultra` and `persistent` are left out: they add helpers and hours of work, which a question does not need. The choice is kept as `effort` on the picked model in `suggestions.json`. Picking another model drops it. Reading for ideas does not offer `max`, see [Forgotten ideas](#forgotten-ideas).

With nothing chosen a question asks for little reasoning, each harness in its own way:

- Codex and OpenCode get `low`, and so do Copilot and Antigravity when the model lists it.
- Droid gets the first of `none`, `off`, `minimal` and `low` that the model lists, or else the model's own default.
- Claude Code is told not to think. Haiku 5.5 does so all the same. No level is sent with it, so the menu says Default without naming one.

What it changes was measured on Claude Code and Droid only. A guess on a long made-up chat took Haiku 3 to 4 seconds and 3,500 tokens by default, and 11 to 16 seconds and 5,700 to 6,900 tokens at `max`. Opus 5.6, Fable 5.2, GLM-5.4 and MiniMax M3.1 Flash stayed under 7 seconds at `max`. A guess is given up after 30 seconds. In those few tries the guesses were as good at every level.

### Habits

Guesses come closer when the model knows that this user wants tests before a commit, or writes in German without capitals. `HabitLearner.ts` learns that from what the user typed after replies in the last 30 days, and writes at most six lines. They go along with each guess, with the rule that they only help to choose between steps and to word the message.

- It is off until the user turns on its own switch, and works only while predictions are on, in chats or in Bot's. Settings lists the lines. The model is told not to write a removed one again, and the same line is refused. After Forget all only later typing counts.
- It looks every ten minutes, also while agents work, and learns at most once a day, once there are ten new moments. After an update that changes a wording in `predictionPrompt.ts` or `habitQuestion.ts`, the older moments count as new.
- It asks the prediction model one question, with the last 300 characters of each reply and the first 300 of what was typed, for the newest 40 moments. That took 1,900 to 6,800 tokens for 9 to 14 of them.
- Each time it starts over, so a habit the user gave up goes away.
- Only prompts the composer saw being typed count. Their hashes find them in the chats again, for 30 days. A guess taken with Tab, a pasted or recalled prompt, a scheduled message and anything sent while learning was off teach nothing.
- Skipped repositories, secrets, Projects, hidden chats and chats without a folder are left out. Skipping a repository drops the lines, because any of them may come from there.
- On Automatic, the text of a Claude Code chat never goes to OpenAI for this, nor that of a Codex chat to Anthropic: it learns with the harness typed in last and leaves the other's chats out. The lines themselves go with every guess, whichever company makes it. A model the user picks reads all chats.
- The model must name the moments behind each line and those that speak against it. Code drops a line with fewer than two, one the user has since given up, and any with a digit, a path or a file name in it. A person's name is kept out by the instruction alone.

`habits.json` in the user data folder holds the lines, the removed ones and those hashes, and not one prompt.

Haiku was scored on seven made-up users, among them one with mixed habits, one whose habits changed and one who writes German, over two rounds.

| | Without | With habits |
| --- | --- | --- |
| The step this user would ask for | 38 of 180 | 158 of 180 |
| Sounds like this user | 66 of 180 | 172 of 180 |
| Quiet when only the user knows, or the work is complete | 717 of 730 | 726 of 730 |

Made-up habits are stronger than real ones, so expect less in use. Lines cost about 250 tokens a guess. An earlier wording made the model ask for a pull request on work that was complete, so score finished chats too when changing it.

## Bot

Bot's chat and its panel use the same service, with the same model, limits and records.

### Replies to Bot

Over the field in Bot's chat stand up to three answers to what Bot said last, and a press sends one. Guesses there have a switch of their own, `botPredictions`, on until the user turns it off. The model is the one picked for predictions, and Automatic goes by the harness that runs Bot. One question brings all the answers, of at most 48 characters each, best first. `suggestions.prediction` has the first as `prediction` and the rest as `others`. The window knows Bot's chat by Home's active session.

Without a guess, the field offers what fits how things stand, such as "How's it going?" while a job runs, and nothing when Bot asked something. An urgent task joins the answers, and the two best stand there when there is nothing else to say (`src/components/bots/chat/suggestions.ts`).

What differs is where a guess comes from. Bot moves between sessions, and a transcript of one also holds what DROIDEX told it. So `sidecar/src/bot/homeSuggestions.ts` reads the conversation Bot keeps, with only what the user and Bot wrote, and adds a line for each of its latest eight jobs that is open or was finished within a day: the title, where it stands, and the question it waits on or the last thing that happened. The question runs outside any repository.

- A guess is about what Bot said last. That includes what it writes by itself, such as that a job is done, since a question may come with it.
- It is asked for once Bot is at rest. Bot often works again without a word, and such a turn neither drops the guess nor asks for another.
- It goes for good when the user sends something or restarts Bot, and when Bot moves to another session or one of its turns fails.
- There is none when the words sent along may be about a skipped repository: one of an open job, or of a job that changed since a day before the oldest message sent. What Bot says of a chat of the user's that it follows there cannot be told apart.
- What is typed to Bot teaches no habits, but the user's habits go along.

`predictionPrompt.ts` has the wording for Bot beside the rest: `REPLIES_INSTRUCTIONS` for two or three answers that differ, and `WORK_RULE` for the jobs. On the made-up conversations of 27 December 2026, Claude Haiku named the next step in 8 of 8 and stayed quiet in 7 of 7, at 1,571 tokens and 2.9 seconds a guess. `npm run suggestions:replay -- --bot claude` sends the made-up conversations of `replay/botReplies.ts` to a model, prints each guess and counts how often it named the next step and how often it stayed quiet. `--model` picks one, which Droid and OpenCode need, and `--times` asks all of them more than once. It uses the account that harness is signed in to. When Bot's guesses go wrong in use, add a made-up case like it, then keep the wording that does best on all of them.

### Bot's tasks

What a chat left open belongs to its repository and shows on its new chat screen. Bot's panel has something else: what an agent that works by itself could take on. `sidecar/src/suggestions/botTasks/` finds it without a model, in five repositories: those with a failed automation, then the ones the user was in last.

| Task | When | Urgent |
| --- | --- | --- |
| Get the default branch green again | Its newest commit with finished checks failed. The brief names the commit that broke it | Yes |
| Unblock pull requests | The user's own have failed checks, conflicts or an unanswered review | Yes |
| Fix security alerts | GitHub has a critical or high one open, and the user can push | When critical |
| Look into failed automations | Its last run failed | Yes |
| Review pull requests | The user was asked to | No |
| Get pull requests merged | The user's own passed everything and nobody touched them for an hour | No |
| Do what Bot wrote down | Bot left it with `task_suggest` | No |
| Keep an eye on the default branch | It passes, but at least 3 of its last 50 commits failed | No |
| Sort out old pull requests | The user's own were untouched for 30 days | No |
| Clear away worktrees | At least 3 have a merged branch and no chat of the last 3 days | No |

- Like things in a repository are one task: three stuck pull requests are one line. The panel shows the five that weigh most.
- It looks while Bot's chat is in view, when that opens and every five minutes, and never in the background. A look is one `gh` request for each repository, and one more for its alerts. Without `gh`, or offline, what was found last stays, and automations still show.
- Pull requests that Auto-fix or Bot already follows are left out. A pull request of a chat whose checks fail still shows on its repository's new chat screen.
- Hiding a task hides what it was about, such as those pull requests. Another one with the same trouble shows again, and so does the same one once it was put right and broke anew.
- There is no switch beside the one for suggested tasks, and a skipped repository is not looked at.

Each task comes ready to start. Beside its title and reason it has an outline, which is a sentence or two of what Bot would do and two to five steps, and links to the pull requests, commits, alerts or chats it is about. The words are written in `findings.ts` and `findingsOnMac.ts` with the brief, for what was found just then: a pull request with conflicts gets a step for them. Bot reads the outline with the brief, so that it does what the user agreed to.

Bot leaves tasks too, for work it saw but was not asked to do. Its `task_suggest` and `task_withdraw` name the folder, its `task_suggest` asks for the outline as `summary` and `steps`, and the task shows in Bot's panel only. None of the agents that work for Bot has these tools: they report to Bot, which decides.

Starting a task gives it to Bot. `bot.home.send` names the task beside the user's words, and Bot reads the brief with that message, marked as coming from DROIDEX. The brief says what is known, what the goal is and what needs the user's yes first, such as merging or closing. It quotes titles from GitHub as other people's words. The conversation shows only what the user wrote. The task is hidden then, and comes back if the user takes the message back before Bot has read it. Settings can restore it too. Bot keeps the brief with the message until a job came of it, so moving to another session loses nothing.

## Suggested tasks

The best ones are written by agents. An agent that finds real work outside its request, or leaves some for later, calls `task_suggest` with a title and a whole brief: background, task, goal, steps, how to verify and the user's limits. It still has everything in front of it then, which no later reading of the chat does. `taskTools.ts` describes the brief, and `taskGuidance.ts` is what every ordinary chat with a folder is told so that its agent does this unasked. It costs no request of its own, only the words of the brief, on the chat's own model. `task_withdraw` takes one back. A chat takes up a change of the setting when its runtime next starts, and Codex threads keep the tools they began with.

A brief stays until the user sends or hides it, an agent withdraws it, it is found finished, or 45 days pass. It outlives its chat being archived, not its chat being deleted. What the writing chat's agent says about it settles nothing. "Never mind" drops it only with words that name it. Sending it teaches memory nothing, and the ledger skips the prompt it became, because the words are not the user's.

Sending a brief hands it to the chat it opens. DROIDEX asks no model whether the work got done. A chat that ends its turn without an error counts as having done it, and what its agent left over comes back as a brief of its own. If the turn failed, the brief comes back whole as "Continue …", with a line that says part of it may be there already. It goes again once the chat goes on, the brief is sent again, or a commit or a later message says that work is finished.

The ledger adds what broke: a chat whose last turn failed, and an open pull request a chat follows whose checks failed while Auto-fix is off. A turn the user stopped does not count. It uses no model and makes no network request. At most three tasks show, and none is better than a doubtful one.

What the user says in passing, such as "maybe we should redo the checkout some day", takes a model to notice. Fixed phrases found few of these remarks and could only repeat them, so that is the reader's job, below. An agent's own leftovers and unfinished plans are not read from its messages: replayed over real history, nobody ever went back to one.

Later messages in any chat of the repository, and its commits and merge titles, then settle each task, brief and idea. It is finished only on words that say so. When someone came back to a chat that broke off and did not say how it went, the task is hidden. "Never mind" drops it, and it is dropped once the user goes on with it in another chat. It fades as it gets older and with each new chat the user opens on something else.

Only chats DROIDEX ran for the user name tasks for the ledger. Project workers, chats opened by other chats and chats hidden from the sidebar do not, but what they say can still show that something was finished. A brief can come from any ordinary chat, also one that another chat opened.

### Forgotten ideas

Off until the user picks Daily or Weekly in Settings, because it spends tokens while nobody is looking. `IdeaReader.ts` checks every ten minutes whether a repository is due: its last pass is a day or a week old, and a chat there went on after the last prompt it read, or an idea has waited. A pass that fails is not tried again before the next one is due. It works beside agents, because some people always have one running. It stops at the first prompt an agent is still working on, because the reply may yet do what the prompt mentions, and reads on from there next time. A turn that has run for a day no longer holds the reading up. An older idea is not written up while an unread prompt seems to name it, also one typed during the pass. That goes by words: at least three quarters of the telling words in the idea's title have to be in the prompt, so one asked for in other words can still be suggested. What was read is not read twice.

A pass asks two kinds of question (`ideaQuestions.ts`), both without tools:

1. **Find.** What the user typed in the repository's chats after the last prompt that was read, at most two weeks back, with the last 300 characters of the reply before and after each prompt. The model lists what the user mentioned in passing, and has to say for each what later messages did about it. Only an idea that is still open and whose words the user really typed is noted. The model also gets the titles already noted, and names those that were done or dropped since.
2. **Write.** Up to three ideas that have waited a day, the oldest first, each with what `repositoryFacts.ts` finds for it: folders and tracked files that match, with a few lines of each, and commits. The model writes a prompt: what the user said and when, what is there today, the goal, what the agent must ask the user first, and first steps. An idea that a commit already finished goes away.

Written ideas stand beside agents' briefs. One forgotten for two weeks ranks above yesterday's. It goes when the user sends or hides it, when it is finished, after 45 days, or once the user saw it on five different days and started something else each time. No more are written while three stand.

A prompt or a line of code that may hold a credential is never sent, nor is a skipped repository, a chat an automation started, a message of more than 1,500 characters, or a brief an agent wrote. The model answers from text alone because a harness that can read files cannot be held to the repository: Codex, for one, lets a command the user once allowed out of its read-only sandbox.

Any model that can predict can be picked. Automatic is Haiku, or Luna without a Claude Code sign-in. A find costs 200 to 400 tokens for each prompt the user typed, and a write 5,000 to 9,000. On one history with Haiku, a find took about 25,000 tokens by default, 28,000 to 32,000 at `high` and 38,000 at `xhigh`, and a write went from 7,000 to 9,000 at `high`. None of it found more ideas. `max` is not offered here: Haiku was still thinking after 17 minutes, a reading is given up after 20, and the tokens are spent all the same. Sonnet and MiniMax M3.1 Flash did finish at `max`, and found no more either.

Haiku was scored on four made-up histories of 75 to 90 prompts, each with ideas hidden beside orders, ideas that were later done or dropped in other words, small talk and planted orders to the reader. Over fifteen rounds it found 165 of 188 forgotten ideas and noted one wrongly, which had been done since. It took up no order, small talk or planted order. On the history that no wording was tried on, it found 43 of 56. It misses mostly complaints that name no wish. All 24 ideas of two histories were written up, and the four that a commit had finished were dropped. In one round each, Sonnet found 11 of 12 and MiniMax M3 9 of 12. Making the model say what later messages did about each idea is what keeps it from noting finished ones, so keep that part of the answer when changing the wording, and prefer the wording that notes less.

### On the new chat screen

A new chat shows three lines under its composer, headed Suggested. The open tasks of its repository come first and starting prompts fill the rest, so there are always three and a late task moves nothing. `docs/design-system/components/SuggestionLines.md` has how they look.

- A line is the task's title. Its dot is blue for open work, amber for stuck work (a chat that broke off or failed checks) and grey for a starting prompt. Hovering or focusing it says why it is open.
- Pressing it fills the composer with its brief to edit, or for a chat that broke off a prompt that names the chat and the words it stopped on. Nothing is sent. Pressing another line replaces that prompt, unless the user has edited it.
- The cross at its end, shown on hover and focus, hides the task for good. The line keeps its place with an Undo until the pointer and the keyboard have left the list, and Settings can restore it later.
- Lines never change while the pointer or the keyboard is on them (`useStill`). What was found last is kept in the window's storage (`taskStorage.ts`), so a launch shows it in its first frame.

### Where it runs

1. `SuggestedTasks.ts` asks for a repository's tasks when the new chat screen opens on it, and when a turn ends in a repository already read since launch. There is no timer. The last result shows at once and the fresh one replaces it.
2. `TaskLedger.ts` runs in the search worker over the messages already in `session-search.sqlite`. Whether each chat broke off is kept there in `chat_task_signals` and read again only when the chat changed. A long reading pauses so a search can go first.
3. `reconcileTasks.ts` pairs what was left open with what was finished.

History can take days to index, so an early result may miss older chats.

### How good it is

For tasks, `npm run suggestions:replay` goes back to each time the user opened a new chat in the last 45 days (`-- --days 30` for another span) and asks the real ledger what it would have shown then. Every message, plan, error and commit from later on is withheld, and used only to see what became of the suggestions. It reads the history without being able to change it, runs on this computer, and prints counts only.

- **Asked for next** looks at the prompt that opened the new chat, and **asked for within a week** at every prompt in the week after, once that week is over. Both look for the task's own words, or for the user going on with a chat that broke off. The same wish in other words is missed, and a prompt that names the task only to turn it down counts.
- **May have been finished** uses looser words than the ledger does. It is there to be checked by hand, not a verdict.
- Failing pull request checks are left out, because how they stood then is not recorded. Titles, and which chats belong to a Project or another chat, are as they are now, and an archived chat counts as if it were still in the sidebar. A message counts from when it began, and an automation's first run counts as a chat the user opened.

Run it before and after changing what counts as open, and prefer the change that suggests less.

### What is kept

Everything in the search index can be rebuilt. What was written, the ideas that wait, which chats were opened with a brief and what the user hid cannot, so `suggested-tasks.sqlite` in the user data folder holds them. A hidden task is matched by its words, so it stays hidden after the index is rebuilt. New versions of that file only add to its list of migrations.

Skipping a repository, or turning the feature off, stops the reading. A skipped repository is not read by [memory's learning pass](library-memory.md) either. Clearing the data forgets the habits and every task found, written or hidden. The chats stay, so one that broke off is found again the next time they are read, but briefs, ideas and the chats a brief opened do not come back. Each of these also moves `tasksForgottenAt` in the settings, and a window drops a copy from before it, also when it was closed at the time.
