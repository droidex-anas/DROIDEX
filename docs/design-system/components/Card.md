# Card

A rounded surface that sets a block off the canvas: a settings group, a profile panel, a project in a list, a comment in a pull request, the context panel.

- `surface` fill, `radius-xl`, overflow clipped. Tone separates the card from `bg`; there is no outline or state ring.
- **On a page** a card sits in the flow and carries the quiet `shadow-sm`: in the light theme the tone step from `bg` is too small to see, and its soft ring gives the card an edge without lifting it. **Floating** over other content, as the context panel does over the transcript, it takes `shadow-lg` instead.
- **Padding**: a card whose rows pad themselves (settings groups, automation fields, comments with a header) brings none. A card that holds content directly pads it with `space-4`: a `subheading` title first, then `body` text in `text-secondary`, then actions `space-4` below.
- Don't nest cards. Inside a card, group things with space or `elevated` fills, never lines under headers or around groups. A chip or tile inside a card steps up the ramp to `elevated`, with `active` on hover.
- Cards stack `space-6` to `space-8` apart on a page, under a [SectionHeader](SectionHeader.md) when they need a name.
- Not a card: popovers, menus, toasts and dialogs float on `raised` and have their own primitives. Transcript cards (tool calls, diffs, inline requests) are drawn by the transcript.
- **API**: `padded` for the `space-4` inset, `floating` for the deep shadow, and `as` (`section`, `article`, `li`) when the card is a landmark or an item in a list. The consumer provides the content and any margin.

Implemented by `Card` in `src/components/ui/Card.tsx`.
