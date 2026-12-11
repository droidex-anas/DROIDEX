# Board

The Design board: frames laid out on a plain surface, and the chrome around them. The design inside a frame scales with zoom; the chrome does not. Chrome drawn in the world layer divides its lengths by `--board-scale`, or sits in `.canvas-chrome`, so an edge, a label, a handle or a pill keeps its screen size at any zoom.

Styles live in `src/features/canvas/`: `canvasBoard.css` (sheets, labels, sheet states), `canvasBoardSelection.css` (selection, size, handles, snap) and `canvasBoardTools.css` (floating bars). Values marked **Today** are what the code draws where it still differs from the spec.

## Surface

- Plain `bg`, edge to edge. No dot grid, pixel grid, texture or vignette at any zoom: frames and their shadows are the only things on it.
- The board takes keyboard focus as a whole and shows the inset `focus-ring` only on `:focus-visible`.

## Frame sheet

- A frame is a sheet: `raised` fill, `radius-xs` (4px), `shadow-sm`.
- **Edge.** A 1px ring of `text` at 9% (`--canvas-sheet-edge`) under the shadow. It carries meaning tone cannot: it separates a dark design from a dark board, where `divider` falls to about 1.04:1.
- The sheet clips the design. A notice across its bottom (`.canvas-sheet-banner`) is `raised` at 94% with the same edge on top; a newer revision's stage sits in its top-right corner as a `raised` chip with `shadow-sm`.

## Frame label

- The row above the sheet, `space-1` above its top edge, with the name's first letter on the sheet's left edge. It drags the frame.
- Name in `label`, `text-muted` at rest and `selection-label` while the frame is hovered, selected or lit from its layers row. A long name ellipsizes; a variant keeps its suffix and shortens its base.
- After the name: the Interacting note in `selection-label`, the kit notes, and the chat tag. The tag is a 20px glyph with a 28px hit area, shown on frame hover, `raised-hover` under the pointer, and the selection tint with `selection-label` while tagged.
- Keyboard focus is a 1.5px `selection` ring around the name, which holds 3:1 on every board.
- **Today:** the name sets 12/18 and the name and tag round at 5px, both off the scale.

## Selection

| What | Line |
| --- | --- |
| Hovered frame, or one lit from its layers row | 1px `selection` |
| Selected frame | 1px `selection`. **Today:** 1.5px |
| A multiple selection's box | 1px `selection` |
| Hovered element (Edit, Design) | 1px `selection`, with its tag pill flush on the left edge |
| Focused element (a pick) | 1.5px `selection` over a `selection` wash at 6% |
| A frame an agent is working on | 2px inset in the agent's presence colour, hidden while the frame is selected |

- Lines are box-shadow rings, never borders, so they add no layout.
- The rubber band is a 1px `selection` line over `selection` at 8%. Snap guides are 1px `selection` lines with end ticks; their distance sits in the size pill's shape.

## Size pill

- Centred under the selected frame, `space-2` below it: `selection` fill, `on-selection` text, `caption` at 500 in tabular figures, padded `space-0.5` × `space-1.5`.
- In Select it is a button that opens the size menu; hover, focus and open mix 18% `text` into the fill.
- **Today:** 1px vertical padding and a 5px radius; the spec is `space-0.5` and `radius-xs`.

## Resize handles

- A corner is an 8px square: 1.5px `selection` edge, `raised` fill, 2px radius (off the scale on purpose: `radius-xs` would read as a path handle's circle). Corners paint above neighbouring frames.
- Each edge is an invisible 10px strip centred on it, with its resize cursor. Edges draw nothing, so a neighbour keeps its presses.

## Sheet states

What a sheet says when it has no live preview: centred, at most 280px wide on screen, a mark on a 32px `radius-md` tile of `text` at 6%, a title in `text` and a detail in `text-muted`.

| State | Mark | Title | Detail |
| --- | --- | --- | --- |
| Empty | layout | Empty frame | Nothing has been written to it yet. |
| Queued | clock | Waiting to build | It builds when a slot is free. |
| Writing, building | none | The stage name in the activity shimmer | none |
| Failed | warning on `danger-soft`, in `danger` | Didn’t build | The first diagnostic and its place, "and N more", and a View source action |
| Cancelled | pause | Build cancelled | Its next change builds it again. |
| Preview not running | play | Preview not running | Select it to run its preview. (Or: paused to keep four previews running.) |

- A stopped frame with a captured picture shows the picture; "Preview not running" is its fallback.
- While an agent works on a blank frame, the sheet takes a faint lattice in its colour for the agent to draw on. The lattice belongs to that sheet; the board never carries one.
- **Compact** sheets keep the title on one line and drop the detail. **Tiny** sheets keep only a failure's mark.
- The action is a secondary control on the sheet: `raised-hover` at rest, `raised-pressed` on hover and keyboard focus.
- **Today:** the title sets 13/20, the detail 12/18, and the action is 26px tall with a 7px radius; the spec is `body-strong`, `caption` and a `control-sm` action at `radius-md`.

## Floating bars

The tool rail (top left), its tool options, the zoom bar (bottom left), the selection bar (bottom centre), the selected frame's toolbar and the board alert. The rail, zoom and selection bars sit `space-3` from the board's edges; the frame toolbar stands 32px off its frame, above the label or below the size pill.

| Part | Spec |
| --- | --- |
| Bar | `raised`, `radius-lg`, padding `space-1`, gap `space-0.5`, `shadow-sm`. No border, no second shadow level. |
| Tool | A square at `radius-md`: `control-md` in the rail, `control-sm` in context bars (tool options, zoom, selection bar, frame toolbar). `icon-md` in `text-secondary`. A text tool pads `space-2.5`. |
| Hover, keyboard focus | `raised-hover`, icon in `text`. |
| Pressed (an armed tool, an option that is on) | `selection` at 14%, icon in `selection-label`. |
| Menu open | `raised-pressed`. |
| Disabled | 40% opacity, `not-allowed`, no hover. A busy tool shows a spinner at full opacity. |
| Tooltip | `ui/Tooltip`: the tool's name, then its shortcut (`Select  V`), on the side away from the board edge the bar sits on. |
| Separator | 1px × 16px in `divider-strong`, centred, between groups only ([rules.md](../rules.md#lines-that-carry-meaning)). |
| Motion | Fills change over `duration-quick`. The selection bar and frame toolbar open with the popover reveal. |

**Today**, where the code differs from the table:

- The zoom bar pads 2px; the frame toolbar rounds at 10px with 28px tools at 6px.
- Context-bar tools are a fixed 28px, not `control-sm`, so they do not follow the UI size.
- Hover is a raw `text` mix at 8%; fills change over 120ms.
- Pressed is `selection` at 16% in the rail and at 14% with `selection` text in the frame toolbar.
- An open menu reads as pressed in the rail and as hover in the frame toolbar.
- Tooltips are CSS `data-tip` pseudo-elements, not `ui/Tooltip`.
- Separators are `text` at 10% in the rail and context bars (the rail's runs across with 6px insets) and 12% in the frame toolbar.
- The version chip in the frame toolbar keeps its `success-soft` tint, and the board alert is `danger` text in a bar of its own at `radius-md`.
