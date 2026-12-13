# UI rules

The checkable rulebook. Anyone building DROIDEX UI, person or agent, follows these exactly. When something isn't covered, pick the closest rule. Don't invent a new value.

## The ten rules

1. **Only tokens.** Every colour, size, space, radius and shadow comes from this system. No hex, no `[13.5px]`, no `rounded-[5px]`.
2. **Thirteen type styles, nothing else.** See the table below. If text needs to look different, it is a different style, not a tweak.
3. **Three weights.** 400 for reading, 500 for anything you click or label, 600 for headings. The first-run setup's `hero` and `headline` titles are the one exception and run lighter, at 400 and 500. Never 300 or 700.
4. **Space and tone, not lines.** Separate things with space and a subtle tone step, never with a line. No outline or stroke around cards, panels, the composer, chips, menus, popovers, sheets, dialogs or inputs, and no divider between rows, under headers, above footers or around groups. Surfaces step in tone (`bg` → `surface` → `elevated` → `raised`), with shadow when they float. Hover, selected and focused things change fill, never add a stroke or ring. A line is allowed only for data tables and the few cases below where it carries meaning tone cannot.
5. **Colour is a signal.** Neutral by default. Colour appears only for links, status, destructive or confirming actions, and the brand mark.
6. **One primary action per surface.** Everything else is secondary or ghost.
7. **Radius grows with size.** 8px controls inside 12px menus inside 16px cards inside 24px dialogs.
8. **Every state, every time.** Rest, hover, pressed, keyboard focus, disabled, plus loading, empty and error where they can happen.
9. **Nothing jumps.** Content that changes size animates or reserves its space. Numbers use tabular figures.
10. **Keyboard first.** Everything reachable, focus visible only for the keyboard, Escape always backs out.

## Lines that carry meaning

Lines are rare. These are the only places one belongs:

- Data tables (Markdown tables, rendered JSON tables, spreadsheet previews) rule their body rows with `divide-y divide-divider` on `<tbody>`, so long rows of cells can be read across.
- Agent-to-agent reports and instruction messages in project chats keep their hairline: it marks who is speaking.
- A completed turn's "Worked for" fold sits on a `divider` hairline, which marks where the agent's work ends and its answer begins. A running turn's fold has none.
- A transcript marker sits between two `divider` hairlines: where the context was compacted, where a fork's inherited history ends, and `New` in `caption` and `text-muted` above the first reply that arrived since the chat was last read. `New` shows when a chat with unread replies opens, stays put while it is open, and goes once the reader leaves the chat or writes in it.
- A dashed drop-target outline is an interaction cue, only while dragging.
- A colour swatch keeps a hairline edge, because an arbitrary user colour must read on any surface.
- Diff lines, gutter markers and the split between a diff's old and new sides encode data.
- `divider-strong` is only for a split that must survive a busy area, such as a docked panel beside the transcript, and for the toolbar separator below.
- A floating toolbar may set its groups apart with one separator: 1px thick, 16px long, in `divider-strong`, centred across the bar. It is the only toolbar line, with one size and one strength; menus, panels and docked toolbars separate their groups by space ([Board](components/Board.md#floating-bars)).
- The keyboard focus ring belongs to individual controls, only on `:focus-visible`.

Everything else separates by space and tone:

- **Grouped rows in a card** (settings groups, automation fields) sit on one `surface` card with no divider between them. Each row carries the same vertical padding, so the rhythm alone separates them; an interactive row also takes a soft `elevated` fill on hover. Never swap a divider for a bordered box or a card nested in the card.
- **Lists and menus** separate items by their padding and highlight the hovered or selected one with a fill.
- **Headers, footers and groups** have no hairline. A sidebar or panel footer uses a soft blur/fade where content scrolls under it.
- **Open layers** (menus, popovers, dropdowns) lift off what's beneath by tone and shadow, which is enough to read as on top in both themes.

Leave surfaces that already work without lines alone.

## Type: what to use where

| Element | Style | Size / line | Weight | Colour |
| --- | --- | --- | --- | --- |
| First-run welcome and closing titles | `hero` | 48 / 52 | 400 | `text` |
| First-run step titles | `headline` | 30 / 36 | 500 | `text` |
| Page title (settings, welcome) | `title` | 22 / 28 | 600 | `text` |
| Markdown h1 | `display` | 24 / 30 | 600 | `text` |
| Dialog and sheet title, markdown h2–h3 | `heading` | 18 / 22 | 600 | `text` |
| Card title, empty-state headline, markdown h4 | `subheading` | 16 / 20 | 600 | `text` |
| Chat messages, markdown body | `prose` | 15 / 24 | 400 | `text` |
| Inputs, sheet body copy | `body-lg` | 14 / 20 | 400 | `text` |
| Rows, menu items, list labels | `body` | 13 / 18 | 400 | `text` |
| Buttons, row titles, selected items | `body-strong` | 13 / 18 | 500 | `text` or `text-secondary` |
| Section headers, tooltips, compact buttons | `label` | 12 / 16 | 500 | `text-muted` (headers), `text` (tooltips) |
| Timestamps, counts, hints, field help | `caption` | 11 / 16 | 400 | `text-muted` |
| Badges | `overline` or `caption` 500 | 10–11 | 500 | status colour |
| Code, terminal | `code` | 12 / 18 mono | 400 | `text` or `text-secondary` |
| Diff gutters, line numbers | `code-sm` | 11 / 16 mono | 400 | `text-muted` |

Temporary exception: the five size-only `mission-*` aliases preserve legacy Mission Control chrome pixel-for-pixel where its markup relied on browser-normal line height. They are not additional type styles and must not be used outside that existing chrome. They are folded into the thirteen styles during the Mission Control redesign, when the aliases and this exception are removed.

**Never use:**

- sizes 9, 10 (except badges), 11.5, 12.5, 15, 17, 19 or 20px;
- bold (700), light (300), or italic in UI chrome;
- uppercase for anything but `overline` badges;
- `prose` in menus or rows, or `caption` for anything people read for more than a glance;
- mono anywhere but code, terminal output and diffs: labels, file names, IDs, token names and values, and numbers that aren't code are sans (with tabular figures for numbers);
- centred text in lists, menus or forms (centre only empty states and the welcome screen);
- more than three text styles in one component.

## Spacing between things

Spacing is how DROIDEX groups things, instead of lines. The closer two things are, the more they belong together.

| Between | Space |
| --- | --- |
| Icon and its label | `space-1.5` (buttons, chips), `space-2` (menu items), `space-2.5` (rows) |
| Label and its field | `space-1.5` |
| Field and its hint | `space-1.5` |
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
| Rows | `space-3` × `space-2` |
| Menus | `space-1.5` around the items; items `space-2` × `space-1.5` |
| Cards | `space-4` |
| Dialogs | `space-6` |
| Tool panels | `space-3` |
| The composer | `space-3` |

## Frame

The screens that fill the main area on their own (Automations, Projects, Pull requests and Settings) share one frame, so moving between them nothing jumps.

- **Sidebar.** The app sidebar is 288 wide by default, and people can drag it between 288 and 480. The width belongs to the person, never to a screen: no screen changes it, and the Settings nav takes the same width, so with the sidebar open the content edge stays put when Settings opens.
- **Two measures.** A page centres one column in the main area: `reading`, 672 (`max-w-page-reading`), for screens read top to bottom, and `wide`, 960 (`max-w-page-wide`), for lists people scan. When the window is narrower the column keeps `space-8` from the edges.
- **Title line.** The top of the page title's box sits 48 below the top of the main area: the 36 drag strip, then `space-3`. The title is `title`, with a short description, a line or two of `body` in `text-muted`, under it and its actions level with it on the right. The page body starts `space-6` below.
- **Which screen uses which.** Automations and the empty Pull requests screen are wide. Projects and every Settings page are reading. The pull request inbox and diff fill the main area edge to edge and keep only the title line.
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
- **One rhythm.** Every component height is even and on the 4px grid (20, 28, 32, 36), and every line height is even (12, 16, 18, 20, 22). Odd sizes are what make things look a pixel off.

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
- **No dead zones in lists and menus.** Items touch (0 gap) and get their spacing from padding, so moving the pointer down a menu never crosses a gap where nothing is highlighted.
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
- **Reserve the gutter** with `scrollbar-gutter: stable`, so content never shifts when scrolling becomes possible or when a dialog locks scrolling.
- **Edge fades** (8–12px masks) are what tell people there's more, not the scrollbar.
- **Never `overflow: scroll`.** Always `auto`, so short content gets no scrollbar at all.

## Sizes

| Thing | Size |
| --- | --- |
| Controls | `control-sm` 28 (icon buttons, compact), `control-md` 32 (buttons, triggers, tabs), `control-lg` 36 (inputs, sheet actions) |
| Icons | `icon-sm` 14 in 12–13px text, `icon-md` 16 in controls, `icon-lg` 20 in empty states |
| Menus | 200–320 wide, items 30 tall |
| Tooltips | up to 240 wide |
| Dialogs | 440 (confirm), 560 (form), 720 (content), 768 wide × 82vh tall (expanded), `radius-2xl` |
| Command palette | 576 (`max-w-palette`), `radius-2xl` |
| Sidebar | 288 by default, resizable to 480; the Settings nav matches it ([Frame](#frame)) |
| Page column | 672 reading (`max-w-page-reading`), 960 wide (`max-w-page-wide`) |
| Reading column | transcript rows 736 (`max-w-transcript`); replies fill the row, edge to edge with cards and the composer |

## Colour budget

On any one screen:

- one accent use for selection;
- status colours only where a status exists;
- at most one coloured action in view.

If a screen has more than three colours besides the neutrals, something is decorative and should go.

## Copy

- **Sentence case.** "Start a new session", not "Start New Session".
- **Buttons say what happens:** "Create pull request", not "OK" or "Submit". Destructive buttons name the thing: "Archive session".
- **Errors say what to do next:** "Branch names can't contain spaces", not "Invalid input".
- **No exclamation marks, no emoji, no "please"** in UI chrome.
- **Status words are states:** Waiting, Working, Ready to review, Done.
- **A running turn's fold names the kind of step it is on,** in plain words on one line: "Thinking 12s", "Running a command 12s", "Reading files 12s". The command, pattern or path is in the open fold, never on this line. Once a note follows below the fold it reads "Working", and when the turn ends, "Worked for 44s".
- **Numbers and units:** "2m ago", "14 files", "+42 −7".

## Illustrations, frames and design systems

- **A kit cover is a brand poster.** It is the picture of the kit's feel, not a screen: the brand colours at full strength, one graphic idea from the brand's geometry or mark, a large headline in the kit's own faces and the mark small, with layered blocks or a sticker for depth. It has no app chrome, window, device, buttons or inputs, since the demos show the product. It works in light and dark, fills its 1200 × 480 box and still reads as a thumbnail.
- **Illustrations are real product screens.** A picker tile, an empty-state picture or a demo inside a document shows the product's own screen as it would ship, cropped hard to what it is about: real words and honest data on the subject, placeholder bars for the rest, no lorem, no plate behind it, no device frame or browser window unless that chrome is the product, and no stock AI decoration. It fills its box exactly, sized in pixels, never to the window.
- **Agent frames look like a serious product.** What the agent draws on the canvas uses real icons and brand marks, the product's own chrome and final copy. No lorem ipsum, placeholder logos, a letter in a coloured square, or "Button" as a label.
- **Token names read as the standard ones.** A design system shows `accent`, `radius-card`, `shadow-md`, never the `--ds-` prefix it is stored under, and a value that refers to another token reads `{accent}`. The full `var(--ds-…)` is only what Copy reference puts on the clipboard; tooltips and toasts name the token bare too.
- **A design system is whole.** Every colour has light and dark values, type sizes come with weights and line heights in fonts that load, the key tokens and each primitive carry a usage note, a cover poster carries its feel and a few demos show it applied. Every scale reads in order, smallest first, and the kit has one rules note.
- **Documents name no author.** A design system document, its notes and an agent proposal never say who wrote or proposed them.

## Phone

DROIDEX also runs in a phone's browser through Remote. Below 640px, or on a phone turned to landscape, the same app takes its phone arrangement; a desktop window 640px and up stays exactly as it was.

- **One phone condition.** Phone is `(max-width: 639px), (hover: none) and (max-height: 500px)`: narrow, or a short touch screen (a phone in landscape). It is the `phone:` variant in classes and `useViewportLayout().phone` in code (`src/hooks/useViewportLayout.ts`). No other viewport query, no other viewport hook.
- **Touch is separate from width.** A narrow desktop window is a phone layout with a mouse. Touch behaviour keys off `(hover: none)` (`useViewportLayout().touch`), never off the width.
- **Hover is never the only way in.** A hover-revealed control hides at rest only where hovering exists: `can-hover:opacity-0 group-hover:opacity-100`, so on touch it shows at rest. Hover fills stay; they simply never trigger.
- **Desktop sizes, touch hit areas.** A phone keeps the desktop visual sizes: 28, 32 and 36px controls, desktop type styles, no 44px rows, headers or buttons. A control smaller than a finger gets the `touch-target` utility (`src/index.css`), an invisible `::before` that grows its hit area to `control-touch` (44px) on touch screens. It needs an element that does not clip, so truncate an inner span. Full-width rows and dense lists keep their height and need none.
- **Long press is the right-click.** Every menu that opens from a right-click also opens from a 450ms press (`useLongPress`), and it opens as a sheet.
- **16px inputs.** Phones zoom into a field under 16px when it takes focus, so every text field, textarea and editor is 16px on a coarse pointer. `src/index.css` does it once for all of them; don't size fields per screen.
- **Sheets, not floating layers.** Dialogs, menus, pickers and selects open as a bottom [Sheet](components/Sheet.md): `surface`, `radius-2xl` top corners, a grab handle, `heading` title, up to `max-h-sheet`, over the `scrim` backdrop (the canvas at 60% on dark, a dark wash on light). Tooltips stay as they are; touch never shows them.
- **Safe areas.** Whatever touches a screen edge clears the notch, rounded corners and home indicator with `pt-safe`, `pb-safe`, `pl-safe` and `pr-safe`. Content scrolls under them; controls never sit in them.
- **Dynamic height.** Full-height layouts use `dvh` (`h-dvh`), which follows the browser's collapsing bars. `100vh` hides the bottom of the screen behind them.
- **The keyboard has one owner.** In the phone layout only, `src/lib/visibleViewport.ts` sets `--app-height` on the root to the visible area above the on-screen keyboard, `data-keyboard` while it is open, which zeroes the bottom safe area, and `data-visible-viewport`, which makes body, moved back by however far iOS pans the page, the containing block of every fixed layer, so sheets fit above the keyboard. The desktop layout, touch tablets included, is never transformed, so anchored popovers keep their place. Components never add their own keyboard padding or listen to the visual viewport.
- **Contain scrolling.** Each scroller on a phone sets `overscroll-behavior: contain`, so reaching the end of a list or a sheet never drags the page behind it. Keep the native bounce.
- **Motion stays on the compositor.** Animate only `transform` and `opacity`. On a phone, expand and collapse cross-fades instead of animating height, text swaps drop the blur, and layout morphs are skipped. Sheets and the drawer slide on `SPRING.panel` and close with a 90ms fade. Reduced motion is a cross-fade or nothing.
- **No drag strip.** A phone has no window to drag: no drag regions, no traffic-light inset, no resize handles.

## Before shipping a screen

- [ ] Only tokens, and only the type styles above.
- [ ] Things separate by space and tone, with shadow when floating. No outlines and no row, header, footer or group dividers; lines only for data tables and the meaningful cases in rule 4.
- [ ] Hover, pressed, keyboard focus and disabled all checked, with no ring on mouse click.
- [ ] Loading, empty and error states designed, not left blank.
- [ ] Popovers stay inside the window at every edge.
- [ ] Ruler test: text, icons and headers start on the content edge, and trailing items end on it.
- [ ] Every hover shape matches its hit area, with no dead gaps between list or menu items.
- [ ] No visible scrollbars at rest, and nothing shifts when one appears.
- [ ] Both themes checked, and every text pair reads (4.5:1).
- [ ] Works at the smallest window size, with long names truncated rather than wrapping.
- [ ] Works on a phone (390 × 844) by touch: 44px targets, nothing hover-only, sheets for layers.
- [ ] Works with reduced motion on.
- [ ] Usable with the keyboard alone.
