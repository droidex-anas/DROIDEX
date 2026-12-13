# Sheet

The phone's modal layer: a panel that slides up from the bottom edge over the page. Dialogs, menus, pickers and selects open in one on a phone (below 640px); on wider windows they keep their centred or anchored form.

- `surface` fill, `radius-2xl` (24px) on the top corners only, `shadow-lg`, full width, `pb-safe` so its foot clears the home indicator. It grows with its content up to `max-h-sheet` (88dvh, at most 720px, and 32px short of the visible area above the on-screen keyboard), so the page stays in view above it, then its body scrolls with `overscroll-behavior: contain`.
- `size="tall"` holds that height (`h-sheet`) instead of fitting the content: the phone's tools sheet, whose tabs change what it holds, keeps its top still.
- A grab handle sits centred at the top: 36 × 4px, `radius-full`, in `active`. A title, when the sheet has one, is `heading` under it, left-aligned on the 16px content edge, with at most one trailing action on its row.
- The backdrop is `bg-scrim` (the theme's `scrim` token), never blurred. A tap on it, Escape, or a drag down the handle past 80px (or a quick flick) closes the sheet. While work is in flight (`dismissible={false}`) none of them do.
- It slides up in 300ms and back down in 200ms, both duration tweens on `transform` only (`SHEET_SLIDE` in src/lib/motion.ts): open on an iOS-sheet ease `cubic-bezier(0.32, 0.72, 0, 1)` with no overshoot, close easing in, with the scrim fading alongside. A tween composites while the content is still mounting, where a spring's per-frame JavaScript stalls with it — the slide never drops a frame to a heavy list. `will-change: transform` is set only while the sheet is moving. With reduced motion it fades in and closes at once.
- Focus moves in on open: on a mouse to the first control, unless the content focused one itself; on touch to the panel itself, so no field raises the keyboard until it is tapped. `initialFocusRef` overrides both. Tab stays inside, and focus returns to the opener on close. Layers it opens stack above it.
- Rows inside it keep their desktop height; a smaller control inside grows only its hit area with `touch-target`. Actions are `control-lg` and may stretch across the foot, the primary one last.
- When `open` turns false the live sheet fades out on its own, inert, with focus back on the opener at once, so it needs no `AnimatePresence`. Unmounting the `Sheet` itself removes it instantly.

## Anatomy

One anatomy for every phone sheet:

- **Grab handle**, subtle and centred; nothing else sits on its line.
- **Title row** (optional): left-aligned `heading` on the 16px content edge, at most one trailing action. No second heading inside the content repeating it.
- **Side padding** is 16px where the sheet authors its own content; row lists (menus, pickers) keep their desktop row padding so rows align with the handle's inset.
- **Rows** are desktop menu rows: a 16px icon, a body label, and a description on its own caption line under the label only where it truly helps (autonomy levels, tool rows), never as noise on every row.
- **Groups** separate with space (`Menu.Divider`, which draws no line) plus a small section label (`Menu.Label`); divider lines are never drawn.
- **No clutter**: no non-essential icon buttons (the model picker's category filter is desktop-only), search only on long lists (the model picker keeps it; short menus never grow one), no keyboard-shortcut hints on touch (`Menu.Shortcut` hides itself), no duplicate headings.
- **Height** fits the content up to `max-h-sheet`; only tall list pickers (models, the tools sheet) hold the full height so filtering never moves the sheet.

```tsx
<Sheet open={open} onClose={close} title="Model">
  …
</Sheet>
```

`title` names the sheet; without one, pass `labelledBy` (the id of a heading inside it) or `aria-label`. `className` lays out the body under the handle.

Implemented by `Sheet` in `src/components/ui/Sheet.tsx`. `Dialog` and `Popover` (and so `Menu`, `Picker` and `Select`) present through it when `useViewportLayout().phone` is true.
