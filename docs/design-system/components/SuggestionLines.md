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

`TaskLine isStacked` is one of Bot's tasks in a narrow list from every repository. It has no icon or dot, so the title starts at the heading's edge. The repository and the reason go on a second line below the title, in `text-muted`. A press sends the task to Bot instead of filling the composer, and the line then reads "Handed over".

## Behaviour

- A press puts the prompt in the composer and moves the keyboard there. A second press replaces the first prompt only if it was not edited.
- Hover or focus on a task shows its reason and a cross, "Don’t suggest again". Starting prompts have neither.
- After the cross, the line stays in place and reads "Won’t be suggested again", with the `Undo` arrow as an icon button. The next line never slides under the pointer.
- Lines hold still while they are pointed at or focused, even when new tasks arrive.
- The reason gives way before the title, and moves into the line's tooltip when the list is narrower than 36rem.

Implemented by `SuggestionLines` in `src/features/suggestions/SuggestionLines.tsx`, on `Row` and `SectionHeader`. The words for each task are in `taskWords.ts` beside it.
