# PanelRow

The context panel's one row language: a section header, rows of a 16px icon, a 13px label and optional meta. Space separates sections.

- **Section header**: an inset [SectionHeader](SectionHeader.md), `label` text in `text-muted`, `space-4` above and `space-1` below.
- **Row**: `control-md` tall, `space-3` side padding, a `space-2.5` gap and `radius-md`. The icon is `icon-md` in `text-muted` (secondary on hover), the label is `body` in `text` and truncates, and meta is 12px muted in tabular figures.
- **Named value**: when the row shows one thing's current value, such as a branch, the label says what it is and `value` holds the value in `body` and `text-muted` on the trailing side. The value truncates and the label does not. An icon alone never tells two values apart.
- Hover is `raised-hover`. The active row is `active`. Neither adds a line, and each fill stops 1px short of the row's top and bottom, so stacked fills stand apart. A row built by hand, because it holds more than `Row` does, takes the same fill from `rowFill`. Menu and picker items draw theirs on the same layer, so a row has one highlight shape everywhere.
- A row without an action renders as plain text, not a button.
- **No divider**: rows separate by their padding and highlight with a fill. Never a line between rows, under the panel header, above its footer or around a section. Scrolling content under the footer gets a soft blur/fade instead.
- The consumer provides the icon, label, meta, `onClick` and active state.

Implemented by `Row` in `src/components/ui/Row.tsx` and `SectionHeader` in `src/components/ui/SectionHeader.tsx`.
