# SettingRow

One setting: what it is and what it does on the left, its control on the right. Settings pages are [Cards](Card.md) of these rows under a [SectionHeader](SectionHeader.md).

- **Text**: the label in `body` `text-primary`, one or two lines of `caption` in `text-muted` under it. Leave the description out when the control says it all, as swatches do.
- **Control**: a switch, a button, or a field 208px wide ([Select](Select.md) without a `className`, a slider), so every field on a page starts on the same line.
- **Pictures** of the choices, such as themes and diff colors, go under the row as a grid of `PreviewCard`s, not squeezed into its end.
- **`SettingFold`** stands for rows few people need, such as every color of a theme. It opens itself when the settings search found something inside.
- **`highlighted`** marks a row the settings search found.

Implemented in `src/components/settingsKit.tsx`.
