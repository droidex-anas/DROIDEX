# Input

The single-line text field used in settings, sheets and search. It is filled, never outlined.

- `field` fill, no border, `radius-md`, `control-md` (32px) tall with `space-3` side padding, `body` text in `text`.
- Placeholder: `text-muted`. Hover steps the fill to `active`. Keyboard focus adds the 1.5px `focus-ring`.
- Invalid: `danger-soft` fill, plus a `caption` hint in `danger` underneath that says how to fix it. No state ring; only keyboard focus adds one.
- Label above in `label` style and `text-secondary`, `space-2` gap. Never use the placeholder as the label.
- **The composer field** (`variant="composer"`) is for the one field a screen is built around, such as the side panel's: `radius-lg`, `prose` text and a round button at its end, like the chat's composer.
- The consumer provides the label, placeholder, value, and error text.

Implemented by `Field` and `Input` in `src/components/ui/Field.tsx`.
