# Badge

A small pill that names what a thing is: an open, merged or closed pull request, a tag. How something is doing (Signed in, 3 failing, Not installed) is a [StatusText](StatusText.md), not a pill.

- `radius-full`, 20px tall, `space-2` side padding, `caption` text in medium weight.
- Each status pairs its soft fill with its text colour: `success-soft` with `success`, `warning-soft` with `warning`, `danger-soft` with `danger`. Neutral uses the `raised-hover` tint with `text-secondary`, so it shows on every layer, a hover card included. A merged pull request keeps GitHub's purple: `presence-violet` on its own 15% wash.
- Always a word, never colour alone. Add a 12px icon for the states people scan for, but never a tick: Resolved or Added already says it.
- The consumer provides the status and the label.

Implemented by `Badge` in `src/components/ui/Badge.tsx`.
