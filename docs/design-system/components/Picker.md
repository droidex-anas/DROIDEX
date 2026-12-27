# Picker

One choice from a list long enough to search, in a [Popover](Popover.md): branches, worktrees, design systems, a workspace or a time zone.

- A search strip heads it: a 14px search icon in `text-muted` and a borderless field on a band of `bg` at 40% that reaches the popover's edges, the same band as the footer. The field's text lines up with the options' labels. A list opened from another one puts its back arrow in the search icon's place. Controls that change the whole list (a spinner while it refreshes, a light/dark toggle) sit at the strip's end.
- Options are [Popover](Popover.md) menu items: the same row, icon, label, `Menu.Description` or `Menu.Text`, `Menu.Meta`, and the `PickedMark` at the end of the chosen option. Groups open with `Menu.Label`, and a line that is not an option (loading, no match) is a `Menu.Note`.
- Actions that are not options (create a branch, open settings) sit in the footer band as item rows.
- The highlight moves with the arrows, Home and End, and with the pointer; it opens on the chosen option, if there is one, and on the first match while searching. Enter chooses the highlighted option, a click chooses the one under the pointer. Focus stays in the search so typing always filters, and Home and End there move the caret. Without a search the list takes focus and the keys itself.
- Options that are one glyph each (emoji) sit in a grid as `cell` options, 36px high, and the arrows move in all four directions.
- The search is a combobox naming the highlighted option, the list a listbox, so a screen reader follows the highlight.
- A picker that takes several options marks each with a circle at its end, filled with a check once picked. Enter takes the highlighted option, or every picked one if there are any; Shift+Enter picks the highlighted one. The footer band says how many are picked and holds the one button that takes them.
- An option that holds others, as a canvas holds designs, says how many beside its label with a fold chevron. A press there, or the right and left arrows while the search is empty, shows and hides them indented under it. Picking it takes them all; with only some picked it says "1 of 3 designs". A search opens it when only what it holds matches.
- Call sites pass options, labels, icons, handlers and the list's maximum height, never row sizing.

Implemented by `Picker` and `usePicker` in `src/components/ui/Picker.tsx`.
