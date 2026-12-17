# HoverCard

The card a `Tooltip variant="card"` shows when the pointer rests on something that has more to say than fits: a link in a message (its page or pull request), a chat in the sidebar. Every hover card has the same anatomy, so they read as one component.

- **Slots, in order**: a context line (an `icon-sm` mark and `label` text in `text-muted`, one line), a title (`body-strong` in `text-primary`, two lines at most), then either a description (`body` in `text-secondary`, two lines) or a status line (a [Badge](Badge.md) and `caption` facts in `text-muted` joined with " · ", tabular figures). Optional media, such as a page's preview image, sits above them edge to edge.
- **Notes**: short labelled sentences after the status line, one per line in `caption` (the label in `text-muted`, the sentence in `text-secondary`, two lines at most), such as a task's "Done when". Each is left out when it has nothing to say.
- **Shape**: `space-3` padding, a `space-1.5` gap between slots, 320px wide with a title (a card with only a context line hugs it), `radius-lg` and `shadow-lg` on the `raised` surface. The radius and shadow come from the Tooltip's card panel.
- **Facts**: short words (an age, a file count) stay whole. A name that can run long, such as a workspace or worktree, goes in a `HoverCardFact`, which leads with an `icon-sm` glyph and truncates. No right-aligned second column.
- The card holds no controls: it describes, and a click goes to the thing under the pointer.
- **Laid in a panel**: the same anatomy can sit in a panel as a [Card](Card.md), as a worker's pull request does. `fill` takes the panel's width instead of 320px; the card's button opens the thing, and any control sits under it in the Card, outside the hover card.

Implemented by `HoverCard` and `HoverCardFact` in `src/components/ui/HoverCard.tsx`. The link cards (`LinkPreviewCard`) and the sidebar's chat card (`SidebarSessionHoverCard`) are built from it.
