# DROIDEX Bot: frontend handoff

What a frontend needs for Bot's screens. The backend is done. Where this file and the code differ, the code wins. The visual design comes from the owner.

Read first: `packages/protocol/src/bot.ts` and `packages/protocol/src/wire/bot.ts` (the contract), `src/features/bot/client.ts` and `chats.ts` (the only client you use, except for its browser page), `docs/design-system/rules.md`, `docs/design-system/engineering.md`.

## Start here: what the screens leave out

Compared field by field on 24 December 2026. The screens show everything below except these, and each is left out on purpose:

- **Depth models** (section 5). Customize lets the user give a kind of work to one agent ("Who does what"), and Bot still picks the model.
- **A commitment's `scope`.** It is the model's own note; its `goal` and criteria say the same to the user.
- **Standing rules and connectors.** Nothing applies the first and nothing is on the wire for the second.
- **Virtualized lists** (section 2.5). Home pages by 50 and the rest is short today.

## 1. What Bot is

Bot is one persistent agent with one conversation, called Home. It turns what the user asks into commitments, hands the work to child chats that it starts on the user's harness accounts, checks the result, and comes back. The sidecar owns all state, records evidence, and asks the user about anything Bot may not do alone. The UI reads that state and sends the user's controls back.

**When it cannot start:** every `bot.*` command answers `unavailable` with the reason, such as a record this version cannot read, and `status` becomes `error`. Its row stays in the sidebar and its chat says why. `client.refresh()` brings the snapshot without opening Home; `home.settings` stays absent until `open()` picks a harness for Home.

**Using the client.** Create one `BotClient` in the app shell, not in a screen, and keep it for the life of the window. Notifications and unread marks need it while no Bot screen is open.

```ts
const client = new BotClient(bridge); // src/lib/bridge.ts
useSyncExternalStore((l) => client.subscribe(l), () => client.getState()); // both are methods, so keep the arrows
```

`BotClientState`:

| Field | Holds |
|---|---|
| `status`, `syncing`, `error` | `idle`, `loading`, `ready` or `error`; a snapshot in flight; the last failure |
| `snapshot` | Everything Bot is and does now, kept current |
| `homeMessages`, `homeLoaded`, `homeNextCursor` | The conversation, oldest first |
| `homeLive` | What Home is doing and writing in the turn under way (section 3) |
| `chats` | The transcripts of the chats that are open in a view, by chat id |
| `files`, `filesLoaded` | The Files list, newest first |
| `activityDetails` | Opened Activity rows, by commitment id |

**Two failure paths. Handle both on every call.**
- The sidecar refused: the promise resolves to `{ ok: false, code, message, current? }`. `code` is `invalid`, `stale`, `not-found`, `refused` or `unavailable`. `message` is written for display.
- The request got no answer: the promise rejects with `BotClientError`, `code` `disconnected`, `timeout` (30 s), `invalid-command` (the UI broke a limit or shape), `invalid-response`, `unsupported-command`, `runtime-replaced`, `disposed` or `command-failed`.

Success is `{ ok: true, ... }`. Never apply `seq` or reply data to your own state: the change arrives through `getState()`.

**Common screen states**

| State | What to read |
|---|---|
| Loading | `status: 'loading'`. The first `open()` can take several seconds: it waits for every sign-in check. |
| Failed to load | `status: 'error'` with `error`. Retry with `open()`. |
| Showing old data | `status: 'ready'` with `error` set: the last refresh failed. |
| Offline | The app's own connection state. Actions reject `disconnected`. |
| Paused | `snapshot.paused`. |
| Signed out | `snapshot.customize[].logins[].connected === false`, with `reason`. With no harness Bot may use, `snapshot.home.settings` is absent; call `open()` again once there is one. |

One section's loading or failure is the return value of the call that section made. The client stores no error per section.

## 2. The four screens

Call `open()` when the first Bot screen mounts. The first call also picks Home's harness: the first signed-in one that is on in Delegation. The harness itself starts with the first message. It does not read Home messages or Files.

Limits (constants in `bot.ts`): name 40, personality 2,000, instructions 4,000, message 20,000, one memory 500, all memory 12,000. `appearance` takes 200 and has no constant. Going over rejects `invalid-command`, except all memory together: that answers `{ ok: false, code: 'invalid' }`.

### 2.1 Home

On mount: `open()`, then `readHome()`.

| Shows | Field |
|---|---|
| Bot's name | `snapshot.profile.name`, else `BOT_DEFAULT_NAME` |
| Conversation | `homeMessages`: kinds `user`, `bot`, `notice`, `divider` |
| The turn under way | `homeLive`, then `snapshot.home.busy` |
| Older pages exist | `homeNextCursor !== undefined` |
| Messages Bot has not been given | `snapshot.home.queued[]` `{ messageId, text, at }` |
| Why nothing happens | `snapshot.home.waiting` `{ what, reason, until }` |
| Harness, model, effort | `snapshot.home.settings`; a change under way is in `home.request` and `home.switching` |
| Waiting on the user | `snapshot.decisions` (section 4). They are not part of the message list. |

| Action | Method | Refusals to expect |
|---|---|---|
| Send | `sendHomeMessage(text)` | rejects `invalid-command` if blank or too long |
| Give Bot a suggested task (section 8) | `bot.home.send` with `task: { workspace, key }` | `not-found` "That task is no longer suggested." Nothing was sent then |
| Take back a message still in `home.queued` | `withdrawHomeMessage(messageId)` | `refused` "It is too late to take that message back." |
| Stop | `stopHome()` | none; also fine when nothing runs |
| React | `reactToMessage({ messageId, reaction })`, `null` removes | `not-found` for a message Bot did not write |
| Older | `readHome({ before: homeNextCursor })` | `not-found` once Bot no longer keeps it |
| Switch harness or model | `updateHomeSettings(...)` | section 3 |
| Pause all, resume | `pause()`, `resume()` | none |
| Restart: the turn under way ends and a fresh session goes on from the checkpoint | `restart()`, then `open()` | `refused` while it moves to other settings |

**Attachments.** The command carries text only. Attach a file the way the composer already does for a harness that reads paths: put an `@/absolute/path` mention in the text.

**Paused** stops Bot's own work: child turns under way are cut short, and nothing starts by itself. The user's messages still reach Home.

### 2.2 Activity

| Shows | Field |
|---|---|
| One row per commitment, newest change first | `snapshot.activity[]`, already sorted |
| Row | `title`, `status`, `preview`, `blocker { text, decisionId, chat? }`, `changedAt`, `working?`, `criteria`, `outputs[]` (file refs: call `listFiles()` and match `ref` in `files` for the title, type and availability), `actions`, `revision`, `sourceMessageId` |
| Opened row | `activityDetails[id]`: the row plus `goal`, `scope`, `source { text, at }`, `timeline[]`, `children[]`, `planned[]?`, `pullRequests[]`, `decisions[]` |
| Agent lined up | `planned[]`: `chat`, `title`, `kind`, `after[]` (the chats it still waits for). It starts by itself, and is in `children` from then on |
| Child | `title`, `state`, `role`, `kind`, `login`, `modelId`, `reasoningEffort?`, `autonomy`, `pending?`, `settingsRevision`, `branch?`, `chat`, `epoch` |
| Pull request | `url`, `head`, `state` (`open`, `merged`, `closed`, `unknown`), `ci` (`passed`, `failed`, `pending`, `unknown`), `owner?` |
| Criterion | `text`, `evidence` (`ci`, `pr`, `review`, `artifact`, `answer`), `state` (`missing` until Bot proves it, `verified`, `stale`), `fact? { summary, boundTo, readAt }`, `addedAfterDispatch?`. With `boundTo: 'own-check'`, `summary` is what Bot saw when it checked the result itself |

Opening a row: `const release = client.trackActivityDetail(id)`, then `readActivity(id)`; call `release()` on close. While tracked it stays current by itself. A `readActivity` result with code `stale` means a newer read replaced it: ignore it.

**Opening a child's chat** (or an old Home segment): `const release = client.trackChat(chat)`, then `readChat(chat)`. Rows are in `chats[chat]` `{ rows, loaded, nextCursor? }` as ordinary `TranscriptEvent`s, so the transcript components render them. They stream while the child works, and the newest page ends with the message still being written; on Droid that page holds finished messages only, so a chat opened in the middle of a message shows the rest of it from there on. After a reconnect only the newest page is shown again. Older rows: `readChat(chat, { before: nextCursor })`. These chats are Bot's: they are in no sidebar list, and the ordinary session commands do not act on them.

**Whether an agent is on it now is `row.working`,** not `status === 'running'`. A job stays `running` while it waits for Bot, a check or a pull request. `working` is absent then, and also while the job is paused, closed or has only lined-up agents. Animate and count by it.

**Buttons come from `row.actions`.** Show cancel, pause, resume, steer, stop and decide only when their command is listed, and pass the ids from that entry. A finished job has none, and one where nothing runs has neither pause nor resume. A child's settings are not in that list: offer them while its `state` is `running`, `waiting` or `idle` and neither Bot nor the commitment is paused.

| Action | Method | Refusals to expect |
|---|---|---|
| Cancel | `cancelCommitment({ commitmentId, revision })` | `stale`; `refused` "That commitment is already ..." |
| Pause, resume | `pauseCommitment(same)`, `resumeCommitment(same)` | as Cancel; `refused` when it already is |
| Steer | `steerCommitment({ commitmentId, revision, text })` | as Cancel; rejects `invalid-command` if blank or too long. Home shows it as `About "<title>" (<id>): <text>`. |
| Stop one child | `stopChat({ chat, epoch })` | `stale`; `refused` "That child is not running." |
| Change a child's model, effort or autonomy | `updateChatSettings({ expectedRevision: settingsRevision, chat, epoch, changes })` | section 3 |
| Decide | `settleDecision` | section 4 |

**The user's own chats in a job.** Bot follows chats and Projects of the user's by itself while a job depends on them, and drops them when it ends. A detail lists them in `chats[]`: `{ chat, handled? }`, absent when there are none. `chat` is an `appSessionId` or a Project's id; read its title and state where the sidebar does. `handled` means the user told Bot to run that chat, so Bot allows its ordinary steps. Show them, open them, and give them no buttons: the user has nothing to manage here.

On `stale`, the new row arrives by itself; let the user press again. Cancel stops the children. Pausing one commitment cuts short the turns of its children. Bot does not replace a child the user stopped without asking first, through a decision.

| Status | Suggested word | Meaning |
|---|---|---|
| `ready` | Not started | Accepted, no child yet |
| `running` | Working | |
| `needs-user` | Needs you | A decision is open |
| `paused` | Paused | |
| `verified` | Done | Every criterion has evidence the sidecar read itself |
| `cancelled` | Cancelled | By the user here, or by Bot when they told it to drop the work |

The type also has `waiting` and `failed`; nothing sets them today. Only `verified` may read as finished. `preview` and timeline `text` are shown as given.

States: loading is `snapshot === null`; empty is `activity.length === 0`; a detail is loading while `activityDetails[id]` is absent.

### 2.3 Files

On mount: `listFiles()`. After that `files` stays current.

| Shows | Field of a row |
|---|---|
| Title | `title` (a workspace file's title is its relative path) |
| What it is | `type`: `doc`, `table`, `image`, `design`, `file`, `change` |
| Where it lives | `ref.kind`: `library` (`artifactId`, `version`) or `workspace` (`outputId`, `path`) |
| From | `commitmentId` (its title is in `snapshot.activity`), `chat?` |
| Time, availability | `createdAt`; `available`, `missing` or `revoked` |

`openFile(ref)` answers `{ availability, ref, path?, root?, changedSince? }`:
- `missing`: the file is gone. `revoked`: its folder is no longer allowed in Delegation. The row updates by itself.
- `library`: `const { artifact } = await readLibraryArtifact(artifactId, version)` (`src/features/library/libraryClient.ts`), then `openArtifact({ artifact, draftKey: null })` (`src/features/library/openedArtifact.ts`). While another artifact is open, that does nothing.
- `workspace`: `openWorkspaceFile(root, path)` or `revealWorkspaceFile(root, path)` (`src/lib/workspaceFileActions.ts`). `changedSince` means the file differs from what Bot recorded.

### 2.4 Customize

On mount: `refresh()`. Harness sign-in and usage are read with a snapshot; signing in elsewhere is not pushed.

| Section | Field | Save |
|---|---|---|
| Name, personality, appearance | `snapshot.profile` | `updateProfile({ expectedRevision, changes })` |
| Instructions | `snapshot.instructions` `{ text, limit, revision }` | `updateInstructions({ expectedRevision, text })` |
| Memory | `snapshot.memory` `{ items[{ id, text, at }], revision }` | `updateMemory({ expectedRevision, items })` |
| Reminders and routines | `snapshot.reminders[]` | `cancelReminder(id)` |
| Home harness, model, effort | `snapshot.home`, `snapshot.customize` | `updateHomeSettings` |
| Delegation | `snapshot.delegation`, `snapshot.customize`, `snapshot.quota` | `updateDelegation({ expectedRevision, delegation })` |
| Connectors | nothing yet (section 7) | |

### 2.5 What to reuse

| Need | Use |
|---|---|
| Buttons, rows, cards, headers | `src/components/ui/`: `Button`, `Row`, `Card`, `SectionHeader`, `PanelHeader`, `Page` |
| Forms | `Field`, `Select`, `Picker`, `SegmentedControl`, `Dialog` |
| Decisions | `src/components/ui/Choice.tsx`; patterns in `src/features/projects/InlinePrompts.tsx` and `ApprovalBody.tsx` |
| Status | `src/components/ActivityStatusGlyph.tsx`, `Badge`, `Spinner`; follow the pattern of `src/features/projects/statusWords.ts`, whose functions take Project types |
| Usage | `src/components/ui/Meter.tsx` |
| Empty, errors | `src/components/ui/EmptyState.tsx`, `toast` in `src/lib/toast.ts` |
| Messages | `src/components/Markdown.tsx`, `src/components/transcript/UserBubble.tsx`, `TimeDivider.tsx`, `JumpToLatest.tsx`, `src/hooks/useFollowLatest.ts` |
| Harness names and marks | `logins[].label`, `src/components/ModelIcon.tsx` with `PROVIDER_MARKS[provider]` (`src/features/providers/providerIdentity.ts`) |
| Bot's browser page | The app's own browser: `state.browsers[chat]` in the store with `src/components/browser/NativeBrowserSurface.tsx`, as `BrowserWorkspace.tsx` does for the open chat. `chat` is `home.activeAppSessionId`, or a child's. `openBrowser`, `reloadBrowser` and `resizeBrowserViewport` in `src/lib/commands.ts` work on it, and the agent's cursor is drawn there already. Who has the page and whether it sleeps: section 3 |
| Long lists | `useVirtualizer`, as in `src/features/library/ArtifactsSection.tsx` |

Virtualize Home (up to 1,000 messages), child transcripts, Activity and Files.

## 3. How Home behaves

**Delivery** (`user.delivery`): `queued` is saved and not yet given to Bot; it goes by itself and can still be withdrawn. While Bot works, it goes into the running turn, which takes it between two steps; until then it stays `queued`, though it has left `home.queued` and can no longer be withdrawn. `delivered` means the model has it, since `readAt`. `unknown` means it may or may not have arrived: it is never sent again, so the user checks and sends it anew. A withdrawn one is `cancelled`. Show `not-delivered`, `refused` and `failed` as not delivered.

**Its browser page.** The user can take the page to themselves and give it back:

```ts
bridge.send({ type: 'browser.setUserControl', appSessionId: chat, userControl: true }); // or false
```

- `state.browsers[chat].userControl` says who has it. Show Take control while it is not true and Hand back while it is, and say that Bot can neither use nor see the page meanwhile.
- Bot stays off the page until it is given back, so the user can sign in unseen. Giving it back, or closing it, has Bot go on with what waited for it. Send `false` only on the user's own click, never when the panel closes.
- The page takes the user's clicks and keys with or without control. Taking it keeps Bot out: a read or step of Bot's that was under way answers that the page changed hands and brings nothing back, and what the page logs or loads meanwhile is never Bot's to read. A sidecar restart leaves the page with the user.
- The page sleeps by itself while nobody uses or shows it, and wakes when the panel shows it or Bot uses it, so there is no command to wake it. `isBrowserPageAwake(useBrowserHost(), browserSessionId)` in `src/lib/browserHost.ts` says which it is.

**The turn under way.** `homeLive` holds rows of the running turn: text as it streams, thinking, and tool calls with their results. When Home finishes a message, that message enters `homeMessages` and its rows leave `homeLive`, so render `homeLive` below the messages and nothing shows twice. One turn can say several things. Bot also takes turns on its own (a child's report, pull request news, a reminder), and those stream the same way. If `busy` is true and `homeLive` is empty, show that Bot is working. When an update needs no word to the user, Bot streams `BOT_QUIET_REPLY` (`NO_MESSAGE`) and no message follows, so hide a live text row for as long as it could still become that.

**Why nothing happens.** `home.waiting.reason` is display text and `until` is when Bot tries again; once that time has passed, show it as about to continue. `what: 'all'` means the user's messages wait too, for example while its harness is signed out. `what: 'updates'` means only Bot's own turns wait, for example to tell the user of a finished job once its account has reached their usage line; a message from the user still goes at once. Show both kinds: one the user cannot see reads as Bot ignoring finished work. At the usage line, offer the way to `quotaShare` in Customize: any change to Delegation has Bot try again at once.

**A turn that failed** leaves a `notice` with `text`. With `limit`, the account ran out: show it as a quiet notice with the reset time (`limit.resetsAt`), not as an error. Bot goes on by itself, so offer no retry button.

**A changed setting.** When the user types "you can always use Safari" to Bot, that counts, as in any chat, and a `notice` with `newSetting: true` says what changed ("Agents can now always use Safari."). It has no `segment`. Show it as a quiet line where it stands, not as a failure.

**Stop** interrupts the running turn, or the one about to take messages already sent. Offer it while `busy`.

**Reactions.** One emoji each way (`isBotReaction`). The user reacts to `bot` messages; Bot reacts to `user` messages, and a reaction can be its whole answer. A reaction is never consent. After a reconnect, an old reaction can stay out of date until its page is read again.

**Dividers.** `{ segment, settings, at }`: Home went on in a new chat on these settings. A model or effort change on the same account adds none.

**Paging.** 50 messages a page, the newest 1,000 kept. `readHome` merges into `homeMessages`; do not merge pages yourself.

**Switching harness, model or effort**

```ts
updateHomeSettings({
  expectedGeneration: home.generation,
  expectedRevision: home.settingsRevision,
  changes: { login?, modelId?, reasoningEffort? }, // null effort = the model's default
  interrupt?: boolean, // stop the running turn instead of waiting for it
}); // { ok: true, requestId, fields, confirmed? }
```

It answers `stale` with `current { revision, generation }` when Home changed first, and `refused` while the last change is still being applied. Otherwise each changed field is `pending`, `applied` or `rejected` with a display `reason`. Later outcomes arrive in `snapshot.home.request.fields`; match `request.requestId` to your receipt, and show a rejection once. While pending, `home.settings` is still what runs. A change on the same account applies between turns. A change of account opens a new chat behind the scenes and carries everything over; `home.switching.target` says where it is going. If it fails, Home stays where it was.

**A child's settings** change with `updateChatSettings`: `fields` and the new `settingsRevision` come back at once, and `pending` on the child is what it takes with its next message. An old `settingsRevision` comes back as `ok` with every field `rejected`, not as `stale`; `stale` means an old `epoch`. `reasoningEffort` cannot be `null` here. Autonomy moves either way, and what the user picks here is the most Bot can give that child afterwards. A child that only reads stays at `off`, and a Devin child that writes starts at `low`. A child cannot change account; Bot starts another one for that.

## 4. Decisions and questions

`snapshot.decisions` is everything waiting on the user; `awaitsUser` is true for each. In a detail, `decisions` is the same for that commitment. Do not work it out from `state`.

| `subject.kind` | Show | Choices |
|---|---|---|
| `native-permission` | `target`, `reason?`, `gate?`, who asks (the child from `chat`, or Bot itself) | `approve`, `deny`, `later` |
| `gate-request` | `action`, `command?`, `reason`, the child | `approve`, `deny`, `later` |
| `merge` | `title`, `#number`, `base`, `head` (short), a link to `pr` | `approve`, `deny`, `later` |
| `user-choice` | `question`, `options[]`, `recommendation?` | `{ kind: 'option', option }`, `{ kind: 'answer', text }`, `later` |
| `app-use` | `app.name`, `does`, `access.reason`, who asks (the child from `chat`, or Bot itself) | `approve`, `always`, `deny`, `later` |

`gate` is `merge-to-main`, `deploy`, `delete`, `spend`, `send-outside` or `change-goal`. A `native-permission` without a gate is a command DROIDEX could not sort, so show it in full.

A step that one of Bot's agents wants to take beyond its autonomy, and that is behind no gate, goes to Bot and is not in these lists. It is only here when the user set that agent's autonomy themselves.

`settleDecision({ decisionId, revision, choice })` needs the revision on screen, so the user never approves something that changed. It returns `{ ok: true, seq, decision }`.

- `open`: waiting. `deferred`: the user chose later; still listed and still answerable.
- `stale`: the live request is gone (a restart, a closed child), or the work went on without the answer, as every such step does after two minutes. It still waits for the user, so show it like `open`. Approving it lets that exact command run once within 30 minutes.
- `settling`, `approved`, `denied`, `expired`: it has left both lists. `expired` means the work was stopped, a higher autonomy let the step run by itself, or nothing is left that could take the answer to an app card. While your own `settleDecision` runs, keep the card and disable its buttons from that promise.

**Bot's own step** (`native-permission` with no `commitmentId`). Bot itself wants to merge, deploy, spend, send something or delete outside its folder. Its turn waits for the answer for two minutes, so keep the card in view in the conversation. After that, or at once when the user picks `later` or sends Bot a message, the turn goes on and the card of a command stays as `stale` or `deferred`; any other step's card closes after the two minutes, and Bot asks again. So an `open` one holds the turn, and one that stayed does not. While Bot is paused a card that stayed cannot be approved, and `settleDecision` says why.

**The folder question.** When a task needs a folder DROIDEX does not know, it arrives as an ordinary `user-choice`: "May Bot work in ...?", with "Keep Bot out", "Let Bot work there" and one that lets it work in any folder. Only the last two allow it, and words of the user's own do not. The folder then shows in Delegation, and the third turns on `delegation.anyFolder`. A folder the user named in their message asks nothing.

**The app card** (`app-use`). A child, or Bot itself, wants to do something in an app on this Mac that the user does not allow there yet. Only the user can answer it. Bot never can, so offer nothing like "let Bot decide".

- Show who asks, the app and the step. `does` is the step in plain words (`Click "Save" in TextEdit`). When the step types something, the text follows on the lines below it: show all of it, since that is what the user allows. `access.reason`, when it is not empty, is the agent's own word, so mark it as such.
- Its three answers are **Allow once** (`approve`), **Always allow** (`always`) and **Don't allow** (`deny`). Always allow gives the app `app.level` (`read`, `click` or `full`) from now on, for every chat and not only Bot's, so say what that covers. It shows in Settings > Computer use, where the user can take it back.
- With `access` the agent asks for the level itself, not for one step (`Let agents read Notes in every chat`). `approve` is then that lasting yes, so show only Allow and Don't allow.
- Bot's own, like a `native-permission` of its own, has no `commitmentId`, so it is in `snapshot.decisions` alone and in no commitment's detail. Its `chat` is `home.activeAppSessionId`.
- The user can take hours. The agent goes on meanwhile, and hears the answer when it comes. A yes for one step holds for 30 minutes.
- It leaves the list as `expired` once nothing can answer it: Bot or the work was paused, the chat was stopped or closed, DROIDEX restarted, or the user answered in Settings. An answer that comes just too late is `refused`: nothing was allowed, and the agent asks again if it still needs to.

**The merge card.** It comes only for a merge into the repository's default branch, since Bot merges into any other branch by itself. Do not title it "Merge to main": name `base`. Approving it is what merges the pull request, with the user's own GitHub login, so make it a deliberate press. It goes by itself when the user merged on GitHub. `settleDecision` answers once GitHub did, which takes some seconds; if it times out, read the outcome in the commitment's `timeline` (`kind: 'pr'`), not in `pullRequests`, which is what the watch last read. `decision.result` in the reply says what came of it: `merged`, `not-merged` (GitHub refused, or the pull request changed since the card), or `merge-unconfirmed` (GitHub gave no answer, has not merged it yet, or merged something other than the card showed). Point the user to the pull request then. Home says why in its next message. After a new push, Bot puts up a new card once the pull request is ready again; approving the old one merges nothing.

For a permission, `result` does not prove the action ran. Refusals carry display text, for example "This work is paused. Resume it, then approve."

## 5. Customize rules

**Revisions.** Every save sends the `revision` that section had when editing began. On mismatch nothing changes and you get `stale` with `current.revision` (Instructions also return `current.text`). Keep the user's draft, show the newer value, and let them save again. Never retry silently.

**Profile.** A string sets a field, `null` resets it, an absent field stays. Blank text and an empty `changes` reject `invalid-command`: send `null` for a cleared field. Bot's own folder is named after it, so a new name also moves that folder, between two of its turns.

**Memory** is Bot's own notes. It writes them itself, so conflicts are real. Send the whole list: kept items with `id`, new ones without.

**Reminders and routines.** `{ id, at, repeat?, until?, text, commitmentId? }`, next first; `repeat` is `daily`, `weekdays`, `weekly` or a number of minutes, and `until` is when a repeating one stops by itself. Bot changes the rhythm in place, so a row keeps its `id`. Bot creates them when asked; here the user can only remove one. A time in the past means it came due and Bot has not taken it up yet: show it as due.

**Delegation.** Send the whole object without `revision`.

| Part | Rules |
|---|---|
| Accounts | `customize[]` lists each harness with its `logins`, `roles` and `models`. The switch is `delegation.logins[] { login, enabled }`; no entry means on, for Home and children alike. The account Home runs on cannot be turned off: `refused`, with the reason. For Droid, `models` is the main account's list. An Alt account's own list is checked on save, which can take 10 s and be refused. |
| Roles | `home`, `reader`, `writer`. `scope` is a technical note, not display text. When `available` is false, show `reason`. Every harness runs readers and writers. Bot itself runs on Codex, Claude Code and Droid. |
| Pins | One per kind of work (`implement`, `review`, `investigate`, `write`): `{ kind, login?, modelId?, reasoningEffort? }`. Without one, Bot chooses. With one, that work waits for that account, so take its pins along when the user turns an account off. |
| Depth models | `{ login, depth: 'deep' or 'standard' or 'light', modelId }` |
| Folders | `workspaces`: absolute paths, each the root of a Git checkout or a folder outside Git. Pick with `pickDirectory()` (`src/lib/desktop.ts`). Bot adds the folders of the sidebar, temporary ones and its own when it first works there, so the list grows by itself. Do not present it as something to set up. One the user removes comes back only when they say so. |
| Any folder | `anyFolder`: Bot may work in every folder without asking first, except those the user took from it. Save `anyFolder: false` to go back to asking. DROIDEX's own data and the home folder itself stay closed, so do not promise every folder. |
| Switches | `unmetered` (harnesses without usage meters may work unattended), `extraUsage` (paid usage past the plan may be spent). Both off by default. |
| Usage line | `quotaShare`, 1 to 100, default 90. Past it Bot holds its own work; the user's messages still go. |

`snapshot.quota[]` is `{ login, pool?, state, usedPercent?, resetsAt?, observedAt? }`, with `state` `below`, `at-line`, `stale` (no current reading) or `unmetered`. Droid has two lines per account, `standard` and `core`.

**Standing rules** (`snapshot.rules`, `updateRules`) are stored, and nothing applies them yet. Build no editor for them.

## 6. Live updates

The client applies every change, recovers from gaps, reconnects and sidecar restarts, and reads open details, chats and Files again when it may have missed something. A component must not:
- subscribe to `bot.*` on the bridge, keep its own copy of the snapshot, or apply a reply to a list;
- poll or call `refresh()` on a timer;
- resend a change after `disconnected`, `timeout` or `runtime-replaced` without the user acting: it may have run;
- forget to call the release function of `trackActivityDetail` or `trackChat`.

Not pushed: sign-in and usage changes outside Bot, and a file deleted on disk. `refresh()`, `listFiles()` and `openFile()` cover these.

**Quitting** with reminders ahead asks first, in `electron/appQuit.cjs`: nothing reminds the user while DROIDEX is closed. The sidecar's `/health` says how many there are and when the next one is due; a paused Bot has none.

**Notifications and unread** are the renderer's work (`src/components/bots/BotNewsTeller.tsx`): a new `bot` message, a decision that arrives and a notice that a turn failed come up as a card in the window or as a notification, by the user's settings for finished chats.

## 7. Connectors

Customize keeps a place beside the harness accounts for connectors such as mail and calendar (`docs/internal/bot-architecture.md` 4.13). Nothing is on the wire yet. Leave room for the section; list no services and show no Connect button until the first one is built.

## 8. Suggestions

`docs/suggestions.md` says how they are made. Both parts use the ordinary suggestion commands and events of `packages/protocol/src/suggestions.ts`. `homeId` is `snapshot.home.activeAppSessionId`: it changes when Bot moves to another session, so read it from the latest snapshot.

**Settings.** `settings.botPredictions` turns on the next message to Bot, off by default. Change it with `suggestions.configure { change: { botPredictions } }`. The model, its effort and the last guess are those of the ordinary predictions, and the switch for habits works when either is on. The tasks follow `settings.tasks` and have no switch of their own.

**The next message to Bot**

- Send what any chat sends, with `homeId`: `app.backgroundWork` with it in `visibleAppSessionIds` while Bot's chat is on screen and as `focusedAppSessionId` while it has the focus; `suggestions.drafting` as the composer stops and starts being empty; `suggestions.dismissPrediction` on Escape. Ask `botPredictions` where an ordinary chat asks `predictions`.
- `suggestions.prediction { appSessionId, prediction }` brings a guess of at most 120 characters, or `null` to take it back. Show it as the composer's grey text, with no button and no hint. It only fills the composer.
- It comes a few seconds after Bot is at rest, at most once for each thing Bot said. Often there is none, which is right: nothing is left to do, or only the user knows the answer.

**Tasks in Bot's panel**

- Send `suggestions.showBotTasks` when the panel opens, after a reconnect, and when `settings.tasksForgottenAt` changes while it is open. `suggestions.botTasks { tasks }` answers and comes again on every change, always the whole list: at most five, best first.
- A task is the ordinary `SuggestedTask` with its `workspace`. `key` is unique only together with that, so use both. `sources[0].title` says where it comes from. When that is Bot's name, its `appSessionId` is a session of Bot's, so do not link it.
- Hide with `suggestions.hideTask { cwd: workspace, key }`, undo with `suggestions.restoreTask { workspace, key }`.
- Give it to Bot with `bot.home.send { requestId, text, task: { workspace, key } }`. `text` is what the conversation shows, such as "Do this: <title>". Leave the brief out, since Bot gets it with the message. The task leaves the list, and comes back if the user takes the message back in time.
- Empty: `tasks: []`. With `settings.tasks` off it is always empty, so say then that suggested tasks are off.

## 9. What the screens do not show yet

Written on 26 December 2026. Take a line out once it is built. The files are in `src/components/bots/chat/` unless they have a path.

1. **Computer use in Bot's chat.** `state.homeLive` has the `computer_use` calls and their results, and the chat only says "Working on it" (`doing.ts`, `DoingBubble.tsx`). Draw the card an ordinary chat has, `src/components/agent-screen/ComputerCard.tsx`. Its live picture (`computerUse.picture`, sent from `src/lib/commands.ts`) now answers for Bot's sessions too. An agent's own page has the same rows in `chats[chat]` while it is open.
2. **A job nobody is on now.** `standingOf` in `jobs.ts` calls every `running` job Working, so its mark keeps turning while it waits for Bot, a check or a pull request. Return `waiting` when `job.working` is not true. That covers the card, the list, the tag and the job page. `suggestions.ts` also reads `status === 'running'`. The buttons already go by `row.actions`, which no longer offers Pause where nothing runs, nor Stop on a closed job, so they need no change.
3. **Agents lined up.** Show `planned` on the job page, below the agents at work, each with what it starts after.
4. **The merge card's title** in `DecisionItem.tsx` says "Merge to main".
5. **Any folder.** `CustomizeTab.tsx` needs the switch for `anyFolder`, shown once it is on.
6. **Suggestions** (section 8): the switch in Settings, the guess in Bot's composer, the tasks in Bot's panel, and `task` in `client.ts sendHomeMessage`. The fixed lines in `suggestions.ts` would stand beside a real guess, so drop them where one shows. `suggestions.botTasks` needs its case in `src/hooks/storeEvents.ts adaptEvent`.
7. **Bot's own card after two minutes** (section 4). `holdsTurn` in `doing.ts` takes every listed step of Bot's own for one that holds its turn, so once a card stays behind, "Working on it" never shows again until it is answered. Check `state === 'open'` there too.

## 10. Acceptance checklist

1. With a `bot.json` it cannot read, its chat says why, the file stays as it is and the rest of the app works.
2. First open shows the name Bot and an empty conversation on a signed-in harness.
3. A sent message goes from queued to delivered; the answer streams, then stays, and shows once.
4. Stop during a long turn ends it, and the next message still works.
5. Send while Home's harness is signed out: the message waits, the screen says why, and it can be taken back.
6. Scroll up past 50 messages: older ones load without a jump.
7. React to a message, then remove the reaction. See Bot's own reaction to one of yours.
8. Change effort: pending, then applied. An effort the model does not have is rejected with its reason.
9. Change harness: a divider appears and the history stays.
10. Ask for work in a folder of the sidebar: one Activity row per outcome, updating in place.
11. Open a row and a child's chat while it works: both update by themselves.
12. Pause, resume, steer and cancel a row; stop one child; change a child's effort.
13. Approve, deny and defer a permission; answer a question with an option and in your own words.
14. Restart with a permission open: it is still there and can be approved.
15. Approve a merge card on a test pull request: it is merged once. Push to another one after its card appeared: approving merges nothing and Bot says why.
16. Open a Library file and a workspace file; delete the latter on disk and open it again: missing.
17. Remove its folder from Delegation: revoked.
18. Edit Instructions in two windows: the second save conflicts and keeps the draft.
19. Edit and delete a memory; remove a reminder.
20. Save a folder outside Git: it is kept. Save one inside a repository, or the home folder: the error names it.
21. Set the usage line below current use: the line reads as reached, and a message to Bot still goes.
22. Restart the sidecar with the screens open: they recover without duplicates.
23. Take control of Bot's browser page: Bot says it cannot use it. Sign in, give it back: Bot goes on by itself. Close the window in between: the app still says who has the page.
24. Have Bot use an app: its card and cursor show in Bot's chat as in any other.
25. A job whose agents are done shows no Pause or Stop, and nothing on it moves.
26. Ask for three agents, the third after the first two: it shows as lined up, then starts by itself.
27. Give Bot a suggested task, then take the message back at once: the task is in the panel again.
28. Leave a card of Bot's own alone for two minutes, or write to Bot while it shows: Bot goes on and answers, the card stays, and approving it later runs that one step.
29. Ask Bot for a normal chat without a folder on another account: it appears under Chats in the sidebar with its first message sent, and opens like any other.
30. Everything works by keyboard, in light and dark, and status is carried by words as well as color.
