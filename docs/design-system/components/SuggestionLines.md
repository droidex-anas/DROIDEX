# SuggestionLines

What a new chat could start with: three lines of text under the composer, with a small `Suggested` heading. They fill the composer. They never send.

## Where and how many

- **Always under the composer, never above it.** Nothing that arrives late may push the mark, the heading or the composer.
- **Always three lines.** Work the folder's earlier chats left open comes first, up to three. Starting prompts fill the rest. A line that arrives late takes another's place, so no height changes.
- Text only: no cards, icons or pictures. Design's start page keeps its picture tiles, because there the picture says what the prompt makes.
- The heading, the dots' icon column and the autonomy control below the composer share one left edge, `space-5` inside the composer's.

## The dot

A `size-1.5` dot in the row's icon column says what a line is before it is read.

| Dot | Meaning |
| --- | --- |
| `link` | Open work from an earlier chat |
| `warning` | Work that is stuck: blocked, stopped on an error, or failing its pull request's checks |
| `text` at 25% | A starting prompt that is always there |

- `warning` comes from what kind of task it is. Nothing here ranks importance, so never use it to say a task matters more.
- The dot is never the only sign. A task's reason, such as "Blocked in Nightly build", shows on hover and on keyboard focus, in `warning` when it is stuck and `text-muted` otherwise.
- Never fill the line, add a chip or draw a coloured edge.

## In Bot's panel

Bot's own suggestions are not these lines. They are the `Suggested` part of its Activity, above the work in progress, and it folds like the other parts (`ActivityGroup`).

- A row has one `Lightbulb` in `text-muted`, whatever the task is about, then the title and one line below it with the repository and the reason. A round `Start` button at its end gives the task to Bot at once.
- The row opens the task's page: what Bot would do in its own words, the steps in a card, the pages or chats it is about, and a full-width `Start task` at the bottom. "Don’t suggest again" stands below that, and its toast has `Undo`.
- Rows hold still while they are pointed at or focused, as the lines do.

## Behaviour

- A press puts the prompt in the composer and moves the keyboard there. A second press replaces the first prompt only if it was not edited.
- Hover or focus on a task shows its reason and a cross, "Don’t suggest again". Starting prompts have neither.
- After the cross, the line stays in place and reads "Won’t be suggested again", with the `Undo` arrow as an icon button. The next line never slides under the pointer.
- Lines hold still while they are pointed at or focused, even when new tasks arrive.
- The reason gives way before the title, and moves into the line's tooltip when the list is narrower than 36rem.

Implemented by `SuggestionLines` in `src/features/suggestions/SuggestionLines.tsx`, on `Row` and `SectionHeader`. The words for each task are in `taskWords.ts` beside it.
