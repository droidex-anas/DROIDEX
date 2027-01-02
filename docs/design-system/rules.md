# UI rules

The checkable rulebook. Anyone building DROIDEX UI, person or agent, follows these exactly. When something isn't covered, pick the closest rule. Don't invent a new value.

## The ten rules

1. **Only tokens.** Every colour, size, space, radius and shadow comes from this system. No hex, no `[13.5px]`, no `rounded-[5px]`.
2. **Four text sizes.** 12, 13, 15 and 18px. See the table below. If text needs to look different, change its weight or colour, not its size.
3. **Three weights.** 400 for reading, 500 for anything you click or label, 600 for headings. The first-run setup's `hero` and `headline` titles are the one exception and run lighter, at 400 and 500. Never 300 or 700.
4. **Space and tone, not lines.** Separate things with space and a subtle tone step, never with a line. No outline or stroke around cards, panels, the composer, chips, menus, popovers, sheets, dialogs or inputs, and no divider between rows, under headers, above footers or around groups. Surfaces step in tone (`bg` → `surface` → `elevated` → `raised`), with shadow when they float. Hover, selected and focused things change fill, never add a stroke or ring. Hover is `raised-hover`, a tint that shows on every layer. Selected is `active` on the window and on cards, and `raised-pressed` on a layer that floats. A line is allowed only for data tables and the few cases below where it carries meaning tone cannot.
5. **Colour is a signal.** Neutral by default. A state is a word ([StatusText](components/StatusText.md)), coloured only when someone must act on it; never a pill, a tick or a dot, except the marks on [suggestions](components/SuggestionLines.md), unread chats, and chats and projects that need you. Colour appears only for links, status, what is picked, destructive or confirming actions, and the brand mark. What is picked carries `PickedMark`, a tick in a small `link` disc; a bare tick never stands alone.
6. **One primary action per surface.** Everything else is secondary or ghost.
7. **Two radii and full.** 8px for controls inside 12px cards, menus and dialogs. See [Sizes](#sizes).
8. **Every state, every time.** Rest, hover, pressed, keyboard focus, disabled, plus loading, empty and error where they can happen.
9. **Nothing jumps.** Content that changes size animates or reserves its space. Numbers use tabular figures.
10. **Keyboard first.** Everything reachable, focus visible only for the keyboard, Escape always backs out.

## Lines that carry meaning

Lines are rare. These are the only places one belongs:

- Data tables (Markdown tables, rendered JSON tables, spreadsheet previews) rule their body rows with `divide-y divide-divider` on `<tbody>`, so long rows of cells can be read across.
- Agent-to-agent reports and instruction messages in project chats keep their hairline: it marks who is speaking.
- A completed turn's "Worked for" fold sits on a `divider` hairline, which marks where the agent's work ends and its answer begins. A running turn's fold has none.
- A transcript marker sits between two `divider` hairlines: where the context was compacted, where a fork's inherited history ends, and `New` in `caption` and `text-muted` above the first reply that arrived since the chat was last read. `New` shows when a chat with unread replies opens, stays put while it is open, and goes once the reader leaves the chat or writes in it.
- In the bot's panel a hairline joins the steps of a job or a suggestion, and runs from a job's mark to the picture of what it made.
- A dashed drop-target outline is an interaction cue, only while dragging.
- A colour swatch keeps a hairline edge, because an arbitrary user colour must read on any surface.
- Diff lines, gutter markers and the split between a diff's old and new sides encode data.
- `divider-strong` is only for a split that must survive a busy area, such as a docked panel beside the transcript, and for the toolbar separator below.
- A floating toolbar may set its groups apart with one separator: 1px thick, 16px long, in `divider-strong`, centred across the bar. It is the only toolbar line, with one size and one strength; menus, panels and docked toolbars separate their groups by space ([Board](components/Board.md#floating-bars)).
- The keyboard focus ring belongs to individual controls, only on `:focus-visible`.

Everything else separates by space and tone:

- **Grouped rows in a card** (settings groups, automation fields) sit on one `surface` card with no divider between them. Each row carries the same vertical padding, so the rhythm alone separates them; an interactive row also takes the hover fill. Never swap a divider for a bordered box or a card nested in the card.
- **Lists and menus** separate items by their padding and highlight the hovered or selected one with a fill.
- **Headers, footers and groups** have no hairline. A sidebar or panel footer uses a soft blur/fade where content scrolls under it.
- **Open layers** (menus, popovers, dropdowns) lift off what's beneath by tone and shadow, which is enough to read as on top in both themes.

Leave surfaces that already work without lines alone.

## Type: what to use where

| Element | Style | Size / line | Weight | Colour |
| --- | --- | --- | --- | --- |
| First-run welcome and closing titles (setup only) | `hero` | 48 / 52 | 400 | `text` |
| First-run step titles (setup only) | `headline` | 30 / 36 | 500 | `text` |
| The code to type on another PC, read across a desk | `headline` | 30 / 36 | 500 | `text` |
| Page title, dialog and sheet title, markdown h1 | `heading` | 18 / 22 | 600 | `text` |
| Card title, empty-state headline, markdown h2 | `prose` semibold | 15 / 24 | 600 | `text` |
| Markdown h3 | `prose` semibold | 15 / 24 | 600 | `text-secondary` |
| Markdown h4 to h6 | `prose` medium | 15 / 24 | 500 | `text-secondary` |
| Chat messages, markdown body, composer and palette search text | `prose` | 15 / 24 | 400 | `text` |
| Rows, menu items, list labels, form inputs, sheet body copy | `body` | 13 / 18 | 400 | `text` |
| Chat titles in the sidebar | `body` | 13 / 18 | 400 | `text-secondary`, `text` for the selected chat |
| Buttons, row titles, selected items | `body-strong` | 13 / 18 | 500 | `text` or `text-secondary` |
| Panel, page and sidebar section headers, tooltips, compact buttons | `label` | 12 / 16 | 500 | `text-muted` (headers), `text` (tooltips) |
| Descriptions under a title or row | `body` | 13 / 18 | 400 | `text-muted` |
| A state in words (Working, Not installed) | `body` | 13 / 18 | 400 | `text-secondary`, or a status colour when someone must act |
| Timestamps, counts, hints, field help | `caption` | 12 / 16 | 400 | `text-muted` |
| Badges, count bubbles | `caption` | 12 / 16 | 500 | status colour |
| Code, terminal | `code` | 12 / 18 mono | 400 | `text` or `text-secondary` |
| Diff gutters, line numbers | `code-sm` | 11 / 16 mono | 400 | `text-muted` |

`code` and `code-sm` follow the separate code size setting. `title`, `display`, `subheading`, `body-lg` and `overline` are not for new work. They remain only on screens not yet moved (Library, Design).

Appearance sets text and spacing apart. The UI font size is the size of `body`, 13 by default. Titles and small text grow half as fast, so a larger size keeps its order: at 14, rows are 14 and section headers and times are still 12. `prose` has the chat font size, 14 by default. Font sizes never change a row, control or icon: Spacing does, in three steps, Compact, Comfortable (the sizes written here) and Roomy. Check a screen at 12, 14 and 18. macOS already tracks its own face for each size, so the reading styles add no letter spacing.

**Never use:**

- text under 12px at the sizes above, except `code-sm`;
- bold (700), light (300), or italic in UI chrome;
- uppercase for anything but the `overline` badges on screens not yet moved;
- `prose` in menus or rows, or `caption` for anything people read for more than a glance, such as a description;
- mono anywhere but code, terminal output and diffs: labels, file names, IDs, token names and values, and numbers that aren't code are sans (with tabular figures for numbers);
- centred text in lists, menus or forms (centre only empty states and the welcome screen);
- more than two text sizes on a screen besides its title, or more than three text styles in one component.

## Spacing between things

Spacing is how DROIDEX groups things, instead of lines. The closer two things are, the more they belong together. The space between two groups is three to four times the space inside them; anything less and the groups blur.

| Between | Space |
| --- | --- |
| Icon and its label | `space-2` (buttons, chips, menu items), `space-2.5` (rows) |
| Label and its field | `space-2` |
| Field and its hint | `space-2` |
| Items in a menu | 0, so hit areas touch |
| Rows in a list | 0, since rows carry their own padding |
| Rows in a grouped card | 0, each row `space-3.5` top and bottom (`space-3` in a dense card such as theme colours); no divider |
| Buttons in a group | `space-2` |
| Fields in a form | `space-4` |
| Title and body in a card or dialog | `space-1` (subtitle), `space-3` (body) |
| Body and actions | `space-4` (cards), `space-6` (dialogs) |
| Groups within a panel | `space-4` |
| Sections on a page | `space-6` to `space-8` |
| Chat turns | `space-6`; tool calls inside one turn `space-2` |
| Window edge to content | `space-4` (panels), `space-8` (pages) |

**Inside components:**

| Component | Padding |
| --- | --- |
| Buttons | `space-3` sides (`space-2.5` small) |
| Rows | `space-3` sides; `control-md` sets the height |
| Menus | `space-1.5` around the items; items `space-2` × `space-1.5` |
| Cards | `space-4` |
| Dialogs | `space-6` |
| Tool panels | `space-3` |
| The composer | `space-3` |

Gaps are `space-1` (4), `space-2` (8), `space-3` (12), `space-4` (16) and `space-6` (24). The one exception is the `space-2.5` (10px) gap between a row's icon and label, shared by every row. Padding may still use the half steps.

## Frame

The screens that fill the main area on their own (Automations, Projects, Pull requests and Settings) share one frame, so moving between them nothing jumps.

- **Sidebar.** The app sidebar is 288 wide by default, and people can drag it between 288 and 480. The width belongs to the person, never to a screen: no screen changes it, and the Settings nav takes the same width, so with the sidebar open the content edge stays put when Settings opens.
- **Two measures.** A page centres one column in the main area: `reading`, 672 (`max-w-page-reading`), for screens read top to bottom, and `wide`, 960 (`max-w-page-wide`), for lists people scan. When the window is narrower the column keeps `space-8` from the edges.
- **Title line.** The top of the page title's box sits 56 below the top of the main area: the 44 window strip, then `space-3`. The title is `heading`, with a short description, a line or two of `body` in `text-muted`, under it and its actions level with it on the right. The page body starts `space-6` below.
- **Which screen uses which.** Automations and the empty Pull requests screen are wide. Projects and every Settings page are reading. The pull request inbox fills the main area edge to edge and keeps only the title line. An open pull request or document has no title line: it opens with a [window bar](components/Page.md).
- **Empty screens keep their title.** A screen with nothing in it still shows its page title, with an [empty state](components/EmptyState.md) in the column.

Build it with `Page` and `PageHeader` ([components/Page.md](components/Page.md)). Pass layout to the element that uses it, as a class or a prop, never as a CSS variable set on the main area or a page container.

## Alignment: the ruler test

Every surface is built on the same few vertical lines, so measuring any screen with a ruler gives the same numbers.

```
panel edge
│ 8px gutter: hover and selected fills start here
│ │ 12px item padding
│ │ │ 20px content edge: text, headers, icons and dividers all start here
│ │ │ │ 16px icon column, then a 10px gap
│ │ │ │ │ 46px label edge
▼ ▼ ▼ ▼ ▼
│ ┌───────────────────────────────┐
│ │  ◇  feature/history      2 ↑  │  trailing meta ends 20px from the right edge
│ └───────────────────────────────┘
```

- **Panel gutter `space-2` (8px).** Hover and selected fills sit 8px inside the panel edge on every side panel, menu and list.
- **Content edge 20px.** The item padding (`space-3`) inside the gutter puts every text start, section header, icon and divider 20px from the panel edge. The right side mirrors it: trailing meta, counts and chevrons end 20px from the right edge.
- **Icon column.** Icons sit in a fixed 16px column. In a list where some rows have icons, a row without one keeps an empty 16px slot, so every label starts at the same x (46px).
- **Headers align to the content edge**, at the same x as the row icons. Never indent them to the labels.
- **Align text to text, and boxes to boxes.**
  - A control with a visible fill (primary or secondary button, input, card) aligns its *box* to the content edge.
  - A control that's invisible at rest (ghost button, row, link) aligns its *text* to the content edge, and its padding hangs into the gutter.
  
  So a ghost "New session" row and the section header above it start their text at the same x, even though only one of them has a hover box.
- **Different lengths, same edge.** A 20-character label above an 8-character button looks right when both start on the content edge. It looks wrong when one is centred, when one aligns by its box and the other by its text, or when the button is stretched to match the label. Never centre stacked items of different lengths in a sidebar or panel.
- **Widths.** Buttons size to their label with `space-3` padding and a 64px minimum. Side-by-side buttons are equal width only when they're equal choices, as in a segmented control. Full-width buttons are only for sheets on narrow panels, with the label centred.
- **Vertical alignment.**
  - Single-line items centre vertically.
  - Mixed sizes on one line, such as a header and its trailing caption, align on the baseline, not the centre.
  - In multi-line rows, the icon centres on the first line, not on the whole row.
- **Numbers align right** in columns, in tabular figures, so the digits line up. A Markdown table follows the alignment its author gave each column.
- **One rhythm.** Every component height is even and on the 4px grid (20, 28, 32, 36 for pane headers and 44 for the window strip), and every line height is even (16, 18, 22, 24). Odd sizes are what make things look a pixel off.

## Text alignment

| Content | Alignment |
| --- | --- |
| Labels, rows, menus, forms, messages, headings (the default) | Left |
| Trailing meta, numbers in columns, timestamps, shortcuts | Right |
| Empty states, the welcome screen, badges, icon-only buttons | Centre |
| Anything | Never justified |

## Hit areas and click distance

- **The hover shape is the hit shape.** What lights up on hover is exactly what's clickable, edge to edge. There are no dead pixels inside a highlighted row and no clickable area outside it.
- **Minimum 28×28px** (`control-sm`) for anything clickable, even a 14px icon. WCAG's minimum is 24px.
- **No dead zones in lists and menus.** Items touch (0 gap), so moving the pointer down a list never crosses a gap where nothing is highlighted. Every row, in a list, a menu, a picker or a tree, draws its fill 1px inside its top and bottom edge, with `radius-md` corners, so two fills stand 2px apart while the whole row stays clickable.
- **Toolbars.** Icon buttons sit `space-1` apart, or `space-0.5` inside a floating bar padded `space-1`. Keep destructive actions at least `space-3` away from frequent ones, or behind a menu.
- **Short travel.** Put an action next to what it acts on:
  - row actions inside the row, at its trailing edge;
  - a menu 4–6px from its trigger;
  - confirm buttons at the bottom-right of a dialog, where the eye ends up.
- **Edges are infinite.** A control touching the window edge extends its hit area to the edge, so people can throw the pointer at it.
- **Hover-revealed actions:**
  - reserve their space, so nothing shifts when they appear;
  - show on row hover *and* on `:focus-within`;
  - fade in over 120ms;
  - are never the only way to do the action (also offer it in the context menu or as a shortcut).
- **Disclosure chevrons trail the label.** A collapsible transcript row puts its chevron right after the label text, hidden until hover or focus, and keeps it visible and rotated while the row is open. The whole row is the toggle, so the chevron is a cue, not the target. The one exception is a completed turn's "Worked for" fold, whose chevron always shows because it is the only sign the turn's steps are inside.
- **Press, then act.** Buttons act on release (`click`). Menus also support press, drag and release, as on macOS. A drag only starts after 4px of movement, so a slightly shaky click never becomes a drag.
- **One action per click.** Disable send, create and merge while they're pending, so a double-click can't fire twice.

## Scrollbars

- **Hidden at rest.** The thumb appears only while scrolling (or being dragged) and fades out about 800ms after scrolling stops. There is never a visible track.
- **When it shows,** it's a 6px pill in `text` at 16% (26% while dragged), with no arrows and no track.
- **Reserve the gutter** with `scrollbar-gutter: stable`, so content never shifts when scrolling becomes possible or when a dialog locks scrolling. That 6px is part of the list's right margin, not added to it: a side panel's list is `pl-2 pr-0.5` and a floating one `pl-1.5`, so highlights stand the same distance from both edges.
- **Edge fades** (8–12px masks) are what tell people there's more, not the scrollbar.
- **Never `overflow: scroll`.** Always `auto`, so short content gets no scrollbar at all.

## The sidebar's list

The app sidebar and the Settings sidebar are one list, built from `Row` and `SidebarHeading`, which folds as `SidebarSectionHeading`. A caller never sets a size of its own.

- **One step.** Everything inside a section is `control-md` tall and touches the next: the heading, folders, chats, "Show more" and "No chats yet". From a heading to its first row is the same step as from row to row.
- **An open folder** has `space-2` under its chats, inside the part that folds, so they read as its own. A closed folder has none, and neither does the last one, where the section gap follows.
- **Nested chats.** A chat another chat started sits under it, one step (`space-4`) in, at the same height and in the same type. At rest the starter looks like any other row; on hover or keyboard focus a chevron fades in in its left inset, and on touch it stays. Folded, which is the default, the row shows the most pressing state among those chats in the marks it already has: the count of what waits on the user, the failed mark or the spinner in its leading slot, or its unread look. The open chat stays in view under a folded row.
- **One section gap.** `space-4` between any two sections, `space-2` on a window under 720px tall (`SECTION_GAP`).
- **Tone.** Menu rows, folder names and Settings are `text`. Chat titles are `text-secondary`; the selected one, and an unread one, is `text`. Icons, times and section headings are `text-muted`; an unread chat's time and a folded heading with something unread step up to `text`.
- **Fill.** Hover is `raised-hover` and selected is `active`, which is always the stronger. When the sidebar is translucent in a dark theme the desktop shows through it, and an opaque step can match what is behind. There `.sidebar-frost`, the app sidebar's own surface, turns `active` into the `raised-pressed` tint for every row in it.

## Sizes

This is the authoritative list. Every surface uses the same sizes. A narrow surface adapts by truncating, wrapping or hiding meta, never by picking smaller sizes.

| Kind | Sizes |
| --- | --- |
| Rows | A sidebar row and any `Row` are `control-md` tall with `space-3` side padding around one `body` line, the height of a menu row. Sidebar section headings stand as tall, in `label` and `text-muted` ([The sidebar's list](#the-sidebars-list)) |
| Controls | `control-sm` 28 (icon buttons, chips, compact), `control-md` 32 (buttons, inputs, menu and picker rows) |
| Text | `caption` and `label` 12, `body` and `body-strong` 13, `prose` 15, `heading` 18 |
| Icons | `icon-sm` 14, `icon-md` 16 (controls and empty states) |
| Radii | `md` 8 (controls, rows, chips, menu items, kbd, tooltips), `lg` 12 (cards, popovers, dialogs, composer, bubbles), `full` |
| Gaps | `space-1` 4, `space-2` 8, `space-3` 12, `space-4` 16, `space-6` 24, plus the 10px `space-2.5` between a row's icon and label |

- **Settled exceptions.** Marks under 20px (checkbox, favicon, activity cell, inline code) keep `xs` 4, because 8 would make them circles. The switch is 24px tall, and the DROIDEX wordmark keeps its own size. The bot's and the teammates' chats, and their texts in other chats, keep the shapes of Messages: texts and cards are 16 and 6 where one text joins the next, and its text field is 24, which makes a single line round at both ends. A new exception needs the owner's yes.
- **The window strip.** Every view's top row, the tab strip and the side panel's tabs are one 44px row (`window-strip`). The chat tabs stand over the chat and the side panel's tabs beside them, never one under the other. Its icon buttons and tabs are `control-md`, `space-1` apart, and the last one ends `space-2` from the edge, so a button that shows and hides a panel stays under the pointer. A pane's own header under it is the 36px [PanelHeader](components/PanelHeader.md). Both keep their height at every UI size.
- **Setup only.** `hero` and `headline` are for first-run setup.
- **The check.** `npm run quality:ui-sizes` fails when a change adds a size outside this list ([engineering.md](engineering.md#enforcement)).

| Thing | Size |
| --- | --- |
| Menus | 200–320 wide, items 32 tall |
| Tooltips | up to 240 wide |
| Dialogs | 440 (confirm), 560 (form), 720 (content), 768 wide × 82vh tall (expanded), 1152 wide × the window's height (full, a document over the view it opened from), `radius-lg` |
| Command palette | 576 (`max-w-palette`), `radius-lg`; results 384 tall, so the field stays put while they change |
| Sidebar | 288 by default, resizable to 480; the Settings nav matches it ([Frame](#frame)) |
| Page column | 672 reading (`max-w-page-reading`), 960 wide (`max-w-page-wide`) |
| Reading column | transcript rows 736 (`max-w-transcript`); replies fill the row, edge to edge with cards and the composer |
| Chat card | 560 (`max-w-chat-card`) for a card that reads as meters, not a table (usage limits); full width in a narrower panel |

## Keeping still

Rule 9 in practice. Moving between views, opening a panel or finishing a load changes the content, never the place of what was already there.

- **Views share their frame.** The window strip, the page title and the content edge hold the same position in every view, so switching views moves nothing that both have.
- **One item or several, same place.** What sits under a tab strip starts at the same height with one tab as with ten. A strip that runs out of room scrolls sideways behind a fade. It never wraps or adds a second row.
- **Notices float.** An error or an update is a [Toast](components/Toast.md) or floats over its pane. It never pushes the content under it.
- **Loading takes the final shape.** A skeleton has the size of what replaces it. A pane whose code is already loaded opens at once, with no skeleton.
- **No flash of another colour.** A surface that paints late, such as a web page, stays covered in its pane's own tone until it has something to show.
- **A button stays under the pointer.** A control that shows and hides something is in the same spot in both states.
- **Counts and actions keep their room.** Badges, diff totals and hover actions have their space before they appear.

## Colour budget

On any one screen:

- one accent use for selection;
- status colours only where a status exists;
- at most one coloured action in view.

If a screen has more than three colours besides the neutrals, something is decorative and should go.

The Library's project folders are the exception. A folder's colour says which project it is, so each keeps its own `presence` colour and prints its cover in shades of it. The colour stays inside the folder: its name, its rows and its page are neutral.

## Copy

- **Sentence case.** "Start a new session", not "Start New Session".
- **Buttons say what happens:** "Create pull request", not "OK" or "Submit". Destructive buttons name the thing: "Archive session".
- **Errors say what to do next:** "Branch names can't contain spaces", not "Invalid input".
- **No exclamation marks, no emoji, no "please"** in UI chrome.
- **Status words are states:** Waiting, Working, Ready to review, Done.
- **A running turn's fold names the kind of step it is on,** in plain words on one line: "Thinking 12s", "Running a command 12s", "Reading files 12s". The command, pattern or path is in the open fold, never on this line. Once a note follows below the fold it reads "Working", and when the turn ends, "Worked for 44s".
- **A report never folds.** A note the agent writes mid-turn that runs to 280 characters or more is a report to the reader (findings, a question, a plan), not narration. It stays in the chat as a five-line `preview-fade` preview with a quiet **Show more** that opens it in place. Short narration ("Running the tests now.") folds with the work. Pictures in a fold stay under its header, open or closed, and a picture the user attached is never shown back to them.
- **Numbers and units:** "2m ago", "14 files", "+42 −7".

## Illustrations, frames and design systems

- **A kit cover is a brand poster.** It is the picture of the kit's feel, not a screen: the brand colours at full strength, one graphic idea from the brand's geometry or mark, a large headline in the kit's own faces and the mark small, with layered blocks or a sticker for depth. It has no app chrome, window, device, buttons or inputs, since the demos show the product. It works in light and dark, fills its 1200 × 480 box and still reads as a thumbnail.
- **Illustrations are real product screens.** A picker tile, an empty-state picture or a demo inside a document shows the product's own screen as it would ship, cropped hard to what it is about: real words and honest data on the subject, placeholder bars for the rest, no lorem, no plate behind it, no device frame or browser window unless that chrome is the product, and no stock AI decoration. It fills its box exactly, sized in pixels, never to the window.
- **Seasonal art is a guest.** It sits behind a chat that has not started and only over the plain background, in the app's halftone and the harness's own colour. It is on by default in its season, one button turns it off and the choice is remembered. It takes no focus and no click meant for a control, holds still with reduced motion, rests when the window is not in use, and loads only in its season.
- **Agent frames look like a serious product.** What the agent draws on the canvas uses real icons and brand marks, the product's own chrome and final copy. No lorem ipsum, placeholder logos, a letter in a coloured square, or "Button" as a label.
- **Token names read as the standard ones.** A design system shows `accent`, `radius-card`, `shadow-md`, never the `--ds-` prefix it is stored under, and a value that refers to another token reads `{accent}`. The full `var(--ds-…)` is only what Copy reference puts on the clipboard; tooltips and toasts name the token bare too.
- **A design system is whole.** Every colour has light and dark values, type sizes come with weights and line heights in fonts that load, the key tokens and each primitive carry a usage note, a cover poster carries its feel and a few demos show it applied. Every scale reads in order, smallest first, and the kit has one rules note.
- **Documents name no author.** A design system document, its notes and an agent proposal never say who wrote or proposed them.

## Phone

DROIDEX also runs in a phone's browser through Remote. Below 640px, or on a phone turned to landscape, the same app takes its phone arrangement; a desktop window 640px and up stays exactly as it was.

- **One phone condition.** Phone is `(max-width: 639px), (hover: none) and (max-height: 500px)`: narrow, or a short touch screen (a phone in landscape). It is the `phone:` variant in classes and `useViewportLayout().phone` in code (`src/hooks/useViewportLayout.ts`). No other viewport query, no other viewport hook.
- **Touch is separate from width.** A narrow desktop window is a phone layout with a mouse. Touch behaviour keys off `(hover: none)` (`useViewportLayout().touch`), never off the width.
- **Hover is never the only way in.** A hover-revealed control hides at rest only where hovering exists: `can-hover:opacity-0 group-hover:opacity-100`, so on touch it shows at rest. Hover fills stay; they simply never trigger.
- **Desktop sizes, touch hit areas.** A phone keeps the desktop's control and type sizes. Single-line rows (`Row`, the sidebar's chats) grow to `control-touch`, since a list is what a thumb hits most. A control smaller than a finger gets the `touch-target` utility (`src/index.css`), an invisible `::before` that grows its hit area to `control-touch` (44px) on touch screens. It needs an element that does not clip, so truncate an inner span. Rows need none.
- **Long press is the right-click.** Every menu that opens from a right-click also opens from a 450ms press (`useLongPress`), and it opens as a sheet.
- **16px inputs.** Phones zoom into a field under 16px when it takes focus, so every text field, textarea and editor is 16px on a coarse pointer. `src/index.css` does it once for all of them; don't size fields per screen.
- **Sheets, not floating layers.** Dialogs, menus, pickers and selects open as a bottom [Sheet](components/Sheet.md): `surface`, `radius-lg` top corners, a grab handle, `heading` title, up to `max-h-sheet`, over the `scrim` backdrop (the canvas at 60% on dark, a dark wash on light). Tooltips stay as they are; touch never shows them.
- **Safe areas.** Whatever touches a screen edge clears the notch, rounded corners and home indicator with `pt-safe`, `pb-safe`, `pl-safe` and `pr-safe`. Content scrolls under them; controls never sit in them.
- **Dynamic height.** Full-height layouts use `dvh` (`h-dvh`), which follows the browser's collapsing bars. `100vh` hides the bottom of the screen behind them.
- **The keyboard has one owner.** In the phone layout only, `src/lib/visibleViewport.ts` sets `--app-height` on the root to the visible area above the on-screen keyboard, `data-keyboard` while it is open, which zeroes the bottom safe area, and `data-visible-viewport`, which makes body, moved back by however far iOS pans the page, the containing block of every fixed layer, so sheets fit above the keyboard. A tapped field announces the keyboard before the browser reports it, so what rides above the keyboard (`data-keyboard-motion`: `avoid` for a composer or sheet, `pin` for a transcript, `settle`) moves once, with it. A field taking focus is held off screen for a frame, so iOS has nothing to pan for and the header stays put, and once the keyboard is up the focused field scrolls into view in whatever scroller cuts it off. The desktop layout, touch tablets included, is never transformed, so anchored popovers keep their place. Components never add their own keyboard padding; an anchored menu may only re-measure its anchor when the visual viewport resizes.
- **Contain scrolling.** Each scroller on a phone sets `overscroll-behavior: contain`, so reaching the end of a list or a sheet never drags the page behind it. Keep the native bounce.
- **Motion stays on the compositor.** Animate only `transform` and `opacity`. On a phone, expand and collapse cross-fades instead of animating height, text swaps drop the blur, and layout morphs are skipped. Sheets and the drawer slide on `SPRING.panel` and close with a 90ms fade. Reduced motion is a cross-fade or nothing.
- **No drag strip.** A phone has no window to drag: no drag regions, no traffic-light inset, no resize handles.

## Before shipping a screen

- [ ] Only tokens, and only the sizes under [Sizes](#sizes).
- [ ] Things separate by space and tone, with shadow when floating. No outlines and no row, header, footer or group dividers; lines only for data tables and the meaningful cases in rule 4.
- [ ] Hover, pressed, keyboard focus and disabled all checked, with no ring on mouse click.
- [ ] Loading, empty and error states designed, not left blank.
- [ ] Popovers stay inside the window at every edge.
- [ ] Ruler test: text, icons and headers start on the content edge, and trailing items end on it.
- [ ] Every hover shape matches its hit area, with no dead gaps between list or menu items.
- [ ] No visible scrollbars at rest, and nothing shifts when one appears.
- [ ] Nothing jumps between loading, empty, full and failed, or between one tab and several ([Keeping still](#keeping-still)).
- [ ] Both themes checked, and every text pair reads (4.5:1).
- [ ] Works at the smallest window size, with long names truncated rather than wrapping.
- [ ] Works on a phone (390 × 844) by touch: 44px targets, nothing hover-only, sheets for layers.
- [ ] Works with reduced motion on.
- [ ] Usable with the keyboard alone.
