# Kbd

A key or chord shown to the reader: the shortcut at the end of a menu item, the keys in a hint line, a key named inside a sentence.

- `bg` at 70% under it, `radius-sm`, `space-1.5` side padding, `caption` text in `text-secondary`, the sans face in tabular figures. No border and no shadow.
- Write a chord with `formatChord` from `src/lib/shortcuts`: Mac glyphs on a Mac (⌘ ⇧ ⌥ ⌃, then the key: "⇧⌘P"), "Ctrl+Shift+P" elsewhere. A whole chord sits in one chip.
- In a menu item or a palette row it sits at the end, right-aligned (`Menu.Shortcut` does this). In a hint line it leads its words with `space-1.5` between ("↵ Open", "⌘↵ to submit").
- It names a key; it is not a control. A field that records a new shortcut is a control of its own.
- The consumer provides the key text.

Implemented by `Kbd` in `src/components/ui/Kbd.tsx`.
