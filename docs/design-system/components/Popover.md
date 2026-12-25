# Popover

The floating layer for menus, pickers and option lists. See [engineering.md](../engineering.md) for positioning.

- `raised` fill, `radius-lg` (12px), `shadow-lg` (which carries the edge, so no border), `space-1.5` inner padding, and no gap between items so their hit areas touch. Width 200–320px.
- Menu items: `body` text, `space-1.5` × `space-2` padding, `radius-md` (8px), at least `control-md` (32px) tall, 16px icon in `text-muted`. Highlight is `raised-hover`, drawn 1px inside the item's top and bottom like every row's, so neighbouring highlights stand 2px apart while the items still touch.
- Groups and option rows are separated by space, never a line. A group may open with a label (`Menu.Label`): `label` text in `text-muted`. The popover lifts off what's beneath by tone and shadow alone.
- A trailing shortcut is a [Kbd](Kbd.md): a `radius-md` chip of `bg` at 70%, in `caption` and `text-secondary`.
- Short trailing text (a count, a size, a time) is `caption` in `text-muted` with tabular figures (`Menu.Meta`). A line under a label saying what the item does or where it leads is `caption` in `text-muted` (`Menu.Description`). When a row keeps to one line, that description sits beside the label instead, on its baseline, and truncates before the label does (`Menu.Text`).
- One choice of a set carries the `PickedMark`, a tick in a 14px `link` disc, at its end (`Menu.Item checked`); the other choices keep the mark's column so their trailing text lines up.
- A line that is not an item (loading, empty, failed) is `caption` with the item's padding (`Menu.Note`), in `text-muted`, or `danger` for a failure.
- Items set apart at the foot sit on a band of `bg` at 40% that reaches the popover's edges (`Menu.Footer`).
- A list long enough to search is a [Picker](Picker.md): a search strip above the same items.
- Call sites pass items, labels, icons, handlers and placement, never sizing: row height, padding, radius, gap, icon and text sizes all come from the parts above.
- A menu of where a link, a page or the codebase opens is words only, like a system context menu: no icons and no app marks. The places it opens come first, then what it copies, then the rest, each group set apart by space (`Menu.Divider`).
- Destructive items go last after space, with a `danger` label, and a `danger` icon only when the menu's other items carry icons, so labels keep one column. Their highlight is `danger-soft`.
- It starts at its button's left edge and grows right, so its labels stand under the button's and it covers the open page, not the row or the list the button belongs to. When it would leave the window it lines up with the button's right edge instead, or flips above. The positioning does both, so a call site does not ask for an `-end` placement.
- Three kinds of layer hang from the right end instead:
  - Those opened from the right end of the composer, so they stay over it.
  - Those that stay open while a pick changes the width of a button whose right end is fixed, such as the Library filter and an automation's model. From the start they would slide with every pick.
  - The shadow editor, which lines up with its table row, because the value is at the row's end.
- It enters by fading in and rising 4px from the anchor over 120–150ms.
- The consumer provides the anchor, the items and their actions.

Implemented by `Popover` and `Menu` in `src/components/ui/`.
