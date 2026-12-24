# Tooltip

A line or two that names a control or completes a label, shown while the pointer rests on it.

- **Every icon-only button has one**, and nothing needs to be written for it: its `aria-label` is the tip. A control or label with a `title` shows that instead. The system's own tip never appears.
- **It must add something.** A `title` that repeats the text it stands on shows only when that text is cut off. A switch, a pressed control and an open menu show none.
- **Timing**: 500ms for the first, at once while moving between controls, gone 100ms after leaving. Keyboard focus shows it at once, and Escape, a press or scrolling hides it.
- **Look**: `raised`, `radius-md`, `label` text, up to 240 wide, 8px from the control. Above it, or on the side with room.
- **Wrap a control in `Tooltip`** only to say more than its name (a shortcut, why it is disabled), to choose the side, or to show a card, such as a link's preview.

Implemented by `HoverTips` (`src/components/ui/HoverTips.tsx`), mounted once for the app, and `Tooltip` (`src/components/ui/Tooltip.tsx`). Both run on `useTip`, so timing and look change in one place.
