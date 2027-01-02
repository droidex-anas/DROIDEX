# Card

A rounded surface that sets a block off the canvas: a settings group, a profile panel, a project in a list, a comment in a pull request, the context panel.

- `surface` fill, `radius-lg`, overflow clipped. Tone separates the card from `bg`; there is no outline or state ring.
- **On a page** a card sits in the flow and carries the quiet `shadow-sm`: in the light theme the tone step from `bg` is too small to see, and its soft ring gives the card an edge without lifting it. **Floating** over other content, as the context panel does over the transcript, it takes `shadow-lg` instead. **Flat** among the transcript's rows (the spec, sub-agents, the browser, the turn's changes) it carries no shadow: the tone step sets it off.
- **Padding**: a card whose rows pad themselves (settings groups, automation fields, comments with a header) brings none. A card that holds content directly pads it with `space-4`: a `prose` semibold title first, then `body` text in `text-secondary`, then actions `space-4` below.
- **Rows that come and go** are each a `FoldingRow` (`src/components/ui/FoldingRow.tsx`) in an `AnimatePresence initial={false}`, so the rows below travel instead of jumping.
- Don't nest cards. Inside a card, group things with space or `elevated` fills, never lines under headers or around groups. A chip or tile inside a card steps up the ramp to `elevated`, with `active` on hover.
- Cards stack `space-6` to `space-8` apart on a page, under a [SectionHeader](SectionHeader.md) when they need a name.
- Not a card: popovers, menus, toasts and dialogs float on `raised` and have their own primitives. A tool call's output sits in a [ToolPanel](ToolPanel.md) under its [TranscriptRow](TranscriptRow.md), not in a card; a collapsible transcript card opens with the transcript's [card header](TranscriptRow.md#card-header).
- **API**: `padded` for the `space-4` inset, `elevation` (`resting` by default, `floating`, `flat`), and `as` (`section`, `article`, `li`) when the card is a landmark or an item in a list. The consumer provides the content and any margin.

Implemented by `Card` in `src/components/ui/Card.tsx`.
