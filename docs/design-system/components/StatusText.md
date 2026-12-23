# StatusText

The state of something, in a word: Working, Not installed, 3 failing.

- `body` text in tabular figures, on one line. No fill, no tick, no dot.
- `text-secondary` by default. `warning` when the person should look, `danger` when something failed. There is no success colour: working is the normal case and stays quiet.
- An `icon-sm` icon only where people scan a list for one state.
- In a settings row it sits where the control would be, on the shared right edge.
- For what a thing is, rather than how it is doing, use a [Badge](Badge.md).

Implemented by `StatusText` in `src/components/ui/StatusText.tsx`. Every state in the app goes through it, so a change there changes them all.
