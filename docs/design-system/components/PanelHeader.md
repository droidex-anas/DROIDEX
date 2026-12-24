# PanelHeader

The title row a tool pane or side panel opens with: Review, Files, Terminal, and the context panel.

- **One height**: 36px in every pane, under the 44px window strip, with its last button centred under the strip's. It is window chrome, so it does not scale with the UI size setting.
- **Inset**: `space-3` on the leading side, the pane's content edge. `space-2.5` on the trailing side, so a `control-sm` ghost icon button stands centred under the window strip's last button at the base UI size.
- **Leading** (optional): a `size-icon-sm` or `size-icon-md` mark, or a control that names the pane instead of a title, such as the review scope or the open file's chip. A filled control aligns its box to the content edge.
- **Title** (optional): `body-strong` in `text`, one line that truncates. It is an `h1`, the level above the pane's [section headers](SectionHeader.md). A secondary part of the name, such as the terminal's folder, is `text-secondary`.
- **Actions** (optional): ghost icon buttons and short captions on the trailing edge, `space-2` apart. Actions that only matter on hover may fade in, but they keep their space.
- **No lines**: no divider under the header. A header can take the `surface` tone where it sits over `bg` content, as Review's does.
- Panes named in words keep their name without a mark: Agents and Subagents are named by their tab and draw no header row.
- **Field** (optional): stands in the title's place, as the address does in the browser's toolbar.
- **A tool in use**, such as Design Mode, fills its button (`WorkspaceHeaderButton` with `pressed`).
- **Problems** with what the pane shows float over it, 12px from its top, so nothing below moves or resizes.
- Not a panel header: a page's title ([Page](Page.md)).
- The consumer provides the mark, the title and the actions.

Implemented by `PanelHeader` in `src/components/ui/PanelHeader.tsx`.
