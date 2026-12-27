# SectionHeader

The small heading that names a group: a settings section above its card ("Composer", "Voice mode"), a group of rows in a panel ("Environment", "Subagents"), a group on a page ("Suggestions", "Checks").

- **Title**: `label` in `text-muted`, sentence case, one line that truncates. It is an `h2`: the page or panel title is the level above. Sidebar section headings are different: each is `control-md` tall with `space-3` side padding, like the rows under it, in the same `label` and `text-muted`.
- **Description** (optional): a line or two of `body` in `text-muted`, `space-1` under the title, saying what the group holds or how it works.
- **Action** (optional): one trailing control or caption, level with the title and ending on the content edge. Mixed sizes centre on the title's line.
- **On a page** it heads a card. It has no inset, so the title starts where the card's box starts, and `space-2` separates it from the card. The previous card's margin gives the `space-8` above it.
- **In a panel or list** it heads rows (`inset`). It takes the rows' `space-3` inset, so inside the panel's `space-2` gutter the title starts on the 20px content edge, where the rows' icons start; `space-4` above, `space-1` below.
- **No lines**: no divider under the header or around its group. Space alone separates groups.
- Not a section header: the page title ([Page](Page.md)), a pane's title row ([PanelHeader](PanelHeader.md)), a card's own title (`prose` semibold), and menu group labels, which belong to [Popover](Popover.md).
- The consumer provides the title, description and action.

Implemented by `SectionHeader` in `src/components/ui/SectionHeader.tsx`.
