# Board

The Design board: frames laid out on a plain surface, and the chrome around them. The design inside a frame scales with zoom; the chrome does not. Chrome drawn in the world layer divides its lengths by `--board-scale`, or sits in `.canvas-chrome`, so an edge, a label, a handle or a pill keeps its screen size at any zoom.

Styles live in `src/features/canvas/`: `canvasBoard.css` (sheets, labels, sheet states), `canvasBoardSelection.css` (selection, size, handles, snap) and `canvasBoardTools.css` (floating bars). Values marked **Today** are what the code draws where it still differs from the spec.

## Surface

- Plain `bg`, edge to edge. No dot grid, pixel grid, texture or vignette at any zoom: frames and their shadows are the only things on it.
- The board takes keyboard focus as a whole and shows the 1.5px inset `focus-ring` only on `:focus-visible`.

## Clicks on empty board

- A click on empty board, a press released within 4px of where it went down, backs out at once: from Interact, Edit or Design to Select, letting go of Edit's pick, a selected mark and the selected frames. In Select it clears the selection. Design's picks stay in the composer, as they do when Design is left any other way.
- A drag there pans, or draws a selection box with Shift in Select, and leaves the mode and everything picked as it was. While Space is held every press pans and none is a click.
- Frames, their labels and handles, the bars, the context bars and the element panel take their own presses, so a press on them is never a click on empty board. An armed annotation tool takes the click to place its mark.

## Cursors

The board draws a design tool's cursors, not the system arrow.

| Where | Cursor |
| --- | --- |
| The board, its frames and its chrome at rest | Arrow: black, outlined in white |
| Space held | Open hand, over everything on the board |
| Panning; a frame held by its label or its sheet | Closed hand |
| A frame's label | Open hand |
| A selection box being drawn; an armed drawing tool | `crosshair` |
| A frame's edges and corners | `ns-resize`, `ew-resize`; `nwse-resize`, `nesw-resize` |
| A mark's corner handles; a line's ends and a path's points | `nwse-resize`, `nesw-resize`; `move` |
| An element under the pointer in Edit and Design | `pointer` |
| A live frame in Interact | The guest's own |

- The arrow and the hands are 24px SVGs defined once in `canvasBoard.css` (`--board-cursor-arrow`, `-grab`, `-grabbing`), so they stay crisp at any pixel density. Their hotspots are the arrow's tip and the hand's centre, and each falls back to its system keyword. They are black and white in both themes, as the system's cursors are.
- A held Space or a running gesture shows its cursor over the whole board, frames and chrome included.

## Frame sheet

- A frame is a sheet: `raised` fill, `radius-xs` (4px), `shadow-sm`.
- **Edge.** A 1px ring of `text` at 9% (`--canvas-sheet-edge`) under the shadow. It carries meaning tone cannot: it separates a dark design from a dark board, where `divider` falls to about 1.04:1.
- The sheet clips the design. A notice across its bottom (`.canvas-sheet-banner`) is `raised` at 94% with the same edge on top; a newer revision's stage sits in its top-right corner as a `raised` chip with `shadow-sm`.

## Frame label

- The row above the sheet, `space-1` above its top edge, with the name's first letter on the sheet's left edge. It drags the frame.
- Name in `label`, `text-muted` at rest and `selection-label` while the frame is hovered, selected or lit from its layers row, padded `space-0.5` × `space-1` at `radius-xs`, so the row is 20px with `space-1.5` between its parts. A long name ellipsizes; a variant keeps its suffix and shortens its base. Its tooltip (`ui/Tooltip`) gives the whole name and the board's keys.
- After the name: the Interacting note in `label` and `selection-label`, the kit notes, and the chat tag. The tag is a 20px glyph at `radius-xs` with a 28px hit area, shown on frame hover, `raised-hover` under the pointer, and the selection tint with `selection-label` while tagged.
- Keyboard focus is a 1.5px `selection` ring around the name, which holds 3:1 on every board.

## Selection

| What | Line |
| --- | --- |
| Hovered frame, or one lit from its layers row | 1px `selection` |
| Selected frame | 1px `selection` |
| A multiple selection's box | 1px `selection` |
| Hovered element (Edit, Design) | 1px `selection`, with its tag pill flush on the left edge |
| Focused element (a pick) | 1.5px `selection` over a `selection` wash at 6% |
| A frame an agent is working on | 2px inset in the agent's presence colour, hidden while the frame is selected |

- Lines are box-shadow rings, never borders, so they add no layout.
- The rubber band is a 1px `selection` line over `selection` at 8%. Snap guides are 1px `selection` lines with end ticks; their distance sits in the size pill's shape and type.

## Size pill

- Centred under the selected frame, `space-2` below it: `selection` fill, `on-selection` text, `caption` at 500 in tabular figures, padded `space-0.5` × `space-1.5` at `radius-xs`, 20px tall. A multiple selection's box and a picked element carry the same pill.
- In Select it is a button that opens the size menu, with an `icon-sm` chevron and a `Set size` tooltip; hover, focus and open mix 18% `text` into the fill.
- A frame that is not selected shows its size while hovered or lit from its layers row, in neutral chrome: `raised` fill, `text-secondary`, `shadow-sm`. It fades in over `duration-quick`. Selection blue is for the selection only.

## Resize handles

- A corner is a `space-2` square: 1.5px `selection` edge, `raised` fill, 2px radius (off the scale on purpose: `radius-xs` would read as a path handle's circle). Corners paint above neighbouring frames.
- Each edge is an invisible 10px strip centred on it, with its resize cursor. Edges draw nothing, so a neighbour keeps its presses.

## Sheet states

What a sheet says when it has no live preview: centred, at most 280px wide on screen and padded `space-4`, a mark on a 32px `radius-md` tile of `text` at 6%, a title in `body-strong` and `text` `space-3` below it, and a detail in `label` and `text-muted` `space-1` below the title. The detail is read, so it is `label` rather than `caption`.

| State | Mark | Title | Detail |
| --- | --- | --- | --- |
| Empty | layout | Empty frame | Nothing has been written to it yet. |
| Queued | clock | Waiting to build | It builds when a slot is free. |
| Writing, building | none | The stage name in the activity shimmer | none |
| Failed | warning on `danger-soft`, in `danger` | Didn’t build | The first diagnostic and its place, "and N more", and a View source action |
| Cancelled | pause | Build cancelled | Its next change builds it again. |
| Preview not running | play | Preview not running | Select it to run its preview. (Or: paused to keep four previews running.) |

- A stopped frame with a captured picture shows the picture; "Preview not running" is its fallback.
- While an agent works on a frame, the frame wears the agent's edge and a faint (12%) cloud of its colour follows its cursor, over a live design too. A blank frame's sheet stays plain `raised`. No dot or grid pattern appears on a sheet or on the board.
- **Compact** sheets keep the title on one line and drop the detail. **Tiny** sheets keep only a failure's mark.
- The action is `ui/Button` at `size="sm"` (`control-sm`, `label`, `radius-md`) in its `raised` variant, the secondary control on raised chrome: `raised-hover` at rest and `raised-pressed` under the pointer, `space-3` below the detail.

## Column tabs

The board has no Layers or Components panel of its own. While a chat's canvas is on the board, the chat column beside it shows three tabs under its header: Chat, Layers and Components. Their row opens with the board and stays while another canvas loads or a document takes the board's place, so the transcript never jumps. Layers and Components lie over the transcript, which is out of the keyboard's reach under them, and the composer stays at the column's foot on every tab.

- Text tabs in a row padded `space-3`, `space-0.5` apart: `label`, `control-sm` tall, padded `space-2.5`, `radius-md`. `text-muted` at rest and `text` under the pointer; the open tab takes a `raised-hover` fill and `text`.
- The board's Layers toggle and the toolbar's Components tool show their tab, or the chat again from it; so do ⌥1 and ⌥2, and ⌥0 shows the chat, on the board or anywhere in the column but a text field that types them.
- The tablist is one tab stop that the arrows walk.

## Element panel

Edit's inspector floats over the board's right edge instead of taking a column beside it, so nothing on the board moves as it opens or closes: not a frame, the toolbar, the zoom bar, the pane's corner controls or the chat column.

- A `raised` panel, `w-sidebar` wide, at `radius-lg` with `shadow-sm`, its right edge `space-2` in from the board's. It hangs `space-2` below the pane's corner controls, or `space-2` from the top where they are absent, and stands `space-2` above the bars along the board's bottom, however high they reach when that row wraps on a narrow board. Its fields take `field-raised`, as a popover's do.
- It shows from entering Edit to leaving it: how to pick while nothing is picked, then the picked element's styles.
- Fit, zoom, focus and the toast stack keep to the part of the board it leaves; on a board too narrow for the stack beside it, the stack lies over it rather than past the board's left edge. A frame under it is reached by panning, and its preview stays loaded.
- It keeps its own wheel, presses and keys. Escape on a field with nothing to take back hands the keyboard to the board.

## Floating bars

| Bar | Where | What it holds |
| --- | --- | --- |
| Toolbar | Bottom centre, `space-4` from the bottom edge | Select, Interact, Edit element, Design · Draw, Shapes, Text, Note · Components, Import from Figma |
| Tool options | Above the toolbar, `space-2` off it, centred on it, while an annotation tool is armed or a mark is selected | The shapes, then the colours |
| Zoom bar | Bottom left, `space-4` in | Zoom out, the zoom and its menu, zoom in · Fit. Nothing else changes the view. |
| Layers toggle | Top left, `space-4` in | The panel icon. It shows the chat column's Layers tab, pressed while Layers shows, and the chat again from there. |
| Frame toolbar | Over the selected frame | Its version, then its actions |
| Selection toolbar | Over a selection of several frames | `N frames` · align ×6 · distribute ×2 |

- The toolbar centres on the board. Where the board is too narrow to centre it clear of the zoom bar, it moves right of the zoom bar, then onto a line of its own under it.
- The two context bars, the frame toolbar and the selection toolbar, stand 38px off what they act on, above the label row or, where that leaves the board or covers another frame, below the size pill. They follow pan and zoom at screen size and step aside while a drag holds their frames.
- What a board tool could not do is an error toast (`ui/Toaster`) for as long as it holds, not a bar of its own.

| Part | Spec |
| --- | --- |
| Bar | `raised`, `radius-lg`, padding `space-1`, gap `space-0.5`, `shadow-sm`. No border, no second shadow level. |
| Tool | A square at `radius-md`: `control-md` in the toolbar, `control-sm` in every other bar. `icon-md` in `text-secondary`. A text tool pads `space-2.5`. |
| Label | A context bar's subject (`2 frames`) in `label` and `text`, padded `space-2.5`, ahead of a separator. |
| Hover, keyboard focus | `raised-hover`, icon in `text`. |
| Pressed (an armed tool, an option that is on, a panel shown) | `selection` at 14%, icon in `selection-label`. It keeps its fill under the pointer; keyboard focus adds the `focus-ring`. |
| Menu open | `raised-pressed`. |
| Disabled | 40% opacity, `not-allowed`, no hover. A busy tool shows a spinner at full opacity. |
| Tooltip | `ui/Tooltip`: the tool's name, then its shortcut (`Select  V`), on the side away from the board edge the bar sits on: above the bottom bars and the context bars, below the Layers toggle. |
| Separator | 1px × 16px in `divider-strong`, centred, between groups only ([rules.md](../rules.md#lines-that-carry-meaning)). |
| Motion | Fills change over `duration-quick`. The context bars open with the popover reveal. |

**Today**, where the code differs from the table:

- The version chip in the frame toolbar keeps its `success-soft` tint.
