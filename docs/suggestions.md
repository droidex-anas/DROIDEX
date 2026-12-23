# Suggestions

DROIDEX can suggest what to type next. A suggestion only fills the composer. Nothing is sent until the user sends it, and no suggestion answers an approval, a merge, a deploy or a Needs you card.

The user's choices live in Settings > Suggestions and are kept by the sidecar in `suggestions.json` in the user data folder, because turning one off stops its work and not only its display. A file that cannot be read turns suggestions off.

## Prompt predictions

After a reply, the empty composer shows what the user might send next as its placeholder, with a "Tab" hint.

- **Tab** puts it in the draft. **Escape** dismisses it. Every other key does what it always does, Shift+Tab and arrow-key history included, and an open menu keeps Tab for itself.
- It is announced to screen readers as the field's placeholder.
- It is never part of the transcript, chat history or search.

`sidecar/src/suggestions/Suggestions.ts` decides when to ask. A harness makes one guess per answered turn, and only while the chat is on screen in the laptop's window, its composer is empty, it is not a Project and no voice conversation covers it. A guess is dropped as soon as a new turn starts, a draft begins, the chat leaves the screen or the switch goes off, even when it is still on its way. Nothing is asked per keystroke; the composer only reports when a draft begins and ends.

Each harness guesses from the open chat alone. No memories are added and no writing style is stored.

| Harness | How | Cost |
| --- | --- | --- |
| Claude Code | The Agent SDK's `promptSuggestions`, which sends `prompt_suggestion` after a turn's result. DROIDEX switches it for each open chat through `CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION`, the only part Claude Code reads again after launch. | A request on the user's Claude account. Claude Code skips it on a chat's first turn, in plan mode, after an API error and near the plan's limit. |
| Codex | app-server `thread/sample` on the turn that just ended, at low effort, cancelled with `thread/sample/cancel`. | A request on the user's Codex account, mostly cached input. |
| Droid, Devin, OpenCode | No support in the harness. | None. |

`thread/sample` is undocumented and needs Codex 0.164 or newer. DROIDEX does not raise its own minimum for it: an older Codex says it does not know the call, and that chat is not asked again until it is reopened.
