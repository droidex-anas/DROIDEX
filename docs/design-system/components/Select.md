# Select

One value picked from a short list: a field that shows the value and opens a menu of the choices.

- Field: `elevated` fill, no border, `radius-md`, `control-md` (32px) tall with `space-3` side padding, `body` text in `text`, a 14px chevron in `text-muted` at the end that turns over while open. Hover and open step the fill to `active`. Its width is set by the row, usually 160–208px in a settings row.
- The menu is the [Popover](Popover.md) menu: 200–320px wide, matching the field's width when that falls in range, opening under it on the end side. The current value is highlighted on open and carries a 14px check in `accent`. Choosing blinks and closes like every menu item.
- Disabled while a change it depends on is in flight: the field keeps its value at 40% opacity with a not-allowed cursor, and takes no click or key.
- A swatch or logo may lead an option; it shows in the field too. Numbers set in tabular figures.
- Keyboard: Enter, Space, Down or Up opens it on the current value. In the menu the arrows, Home, End and type-ahead move, Enter chooses, Escape and Tab close it and return to the field.
- The field's accessible name is its label and its value ("Diff view: Unified"); the menu is named by the label.
- For two to five options that fit side by side, use [SegmentedControl](SegmentedControl.md). For long lists that need search, use a [Picker](Picker.md).
- The consumer provides the label, options, value, change handler and the field's width.

Implemented by `Select` in `src/components/ui/Select.tsx`.
