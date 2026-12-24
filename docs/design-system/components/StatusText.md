# StatusText

The state of something, in a word: Signed in, Not installed, 3 failing.

- `body` text in tabular figures, on one line. No fill, no tick, no dot.
- `text-secondary` by default. `warning` when the person should look, `danger` when something failed. There is no success colour: working is the normal case and stays quiet.
- An `icon-sm` icon only where people scan a list for one state.
- In a settings row it sits where the control would be, on the shared right edge.
- For what a thing is, rather than how it is doing, use a [Badge](Badge.md).

Implemented by `StatusText` in `src/components/ui/StatusText.tsx`. A change there changes every settled state. Live work (Working, Running) shimmers its words instead, through the one `shimmer-text` class in `src/index.css` ([feel.md](../feel.md)).
