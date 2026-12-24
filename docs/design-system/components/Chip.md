# Chip

A compact picker in the composer's quiet row: the model, the reasoning level and the autonomy level. It names the current choice and opens a menu or popover to change it.

- **Shape**: `control-sm` (28px) tall, `radius-md`, `space-2.5` side padding, a `space-2` gap, a `label` text in medium weight and an `icon-sm` (14px) leading icon. The height, radius and padding match a small [Button](Button.md), so chips and the start-in bar's small ghost buttons line up in one row. With only an icon it is square and needs an `aria-label`.
- **States**: `text-secondary` at rest. Hover adds the `raised-hover` fill and steps the label to `text`. While its menu is open (`aria-expanded`) it takes the pressed `active` fill. `disabled` turns it `text-muted` with a not-allowed cursor, for a chip that cannot act right now (autonomy while a change is pending). `aria-disabled` dims it to `text-muted` at 60% but keeps it focusable, for a chip with nothing to choose whose title says why (reasoning on a model with no levels). Keyboard focus is the global 1.5px `focus-ring`.
- **Content**: the consumer passes the icon, the label and any marks beside it (a model's logo, the fast-mode bolt, Ultracode beside the level). A label that can run long goes in a `truncate` span; the chip shrinks with its row unless a parent holds it.
- No border, no shadow, and no press scale: it sits in a quiet row and only its fill changes.

Implemented by `Chip` in `src/components/ui/Chip.tsx`.
