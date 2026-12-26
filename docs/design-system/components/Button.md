# Button

Soft, borderless controls: 8px text buttons, square-ish icon buttons, round buttons for send and attach, and coloured buttons for actions with consequences.

- **Shape**: `radius-md` (8px) for text and toolbar icon buttons, `radius-full` for send and other standalone round actions. No borders on any variant.
- **Primary** (`dx-btn-primary`): `text` fill with a `bg` label. Hover dims to 90%. One per surface. The send button is its round icon version.
- **Secondary** (`dx-btn-secondary`): `elevated` fill with a `text-secondary` label. Hover steps the fill to `active` and the label to `text`.
- **Raised**: the secondary button on raised chrome, such as a board sheet, where the `elevated` fill would not read (on dark, `raised` is the `elevated` rung). `raised-hover` fill with a `text-secondary` label; hover steps the fill to `raised-pressed` and the label to `text`.
- **Ghost** (`dx-btn-ghost`): no fill and a `text-muted` label. Hover adds `raised-hover`. Use it for toolbar icons and low-stakes actions.
- **Danger** (`dx-btn-danger`): `danger-soft` fill with a `danger` label at rest. Hover fills solid `danger` with a `bg` label, so the click target confirms what it does. Use it for discard, delete and archive.
- **Success** (`dx-btn-success`): the same pattern in `success`. Use it for approve, merge and accept.
- **Update**: solid `update` with an `on-update` label; hover fills `update-hover`. Only for the step that moves DROIDEX to a new release (download, then restart).
- **Sizes**: `control-md` (32px) with a `body-strong` label and `space-3` padding. `dx-btn-sm` is `control-sm` (28px) with a `label` label and `space-2.5` padding. Icon buttons are square at the control size with a 16px icon. The icon and label sit `space-2` apart.
- **States**: hover changes tone only, never adds a line. Keyboard focus is a 1.5px `focus-ring`, shown only on `:focus-visible`, never on click. Disabled is 40% opacity with a not-allowed cursor. Loading swaps the icon for a spinner and keeps the width.
- **API**: one `Button` with `variant` (primary, secondary, raised, ghost, danger, success, update), `size` (sm, md, and lg for the phone client only), `shape` (default, round) and `icon`. Icon-only buttons need an `aria-label`. The consumer provides the label (sentence case, a verb first).

Implemented by `Button` in `src/components/ui/Button.tsx`.
