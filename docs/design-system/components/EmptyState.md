# EmptyState

What a screen or a list shows when it has nothing in it: what belongs here, and the one thing to do about it.

- **Layout**: centred in its column, `space-10` above and below. No card, fill or outline behind it.
- **Picture**: a 16px icon (`icon-md`) in `text-muted`, or, where a feature needs explaining, an illustration in its place, such as the Projects diagram. Never both.
- **Headline**: `prose` in semibold and `text`, `space-3` below an icon and `space-8` below an illustration. Say what is missing in sentence case, with no full stop: "No archived chats".
- **Help**: a line or two of `body` in `text-muted`, `space-1` below the headline, that says how this place fills up or what to do next.
- **Action**: one, `space-4` below the help. A setup screen may put its own controls there instead. Primary only when it is the screen's main action; otherwise secondary.
- Keep the page title above it. An empty screen is still that screen ([Frame](../rules.md#frame)).
- Loading is not empty: show a loading line or a skeleton, not an empty state.
- The consumer provides the icon or illustration, the copy and the action.

Implemented by `EmptyState` in `src/components/ui/EmptyState.tsx`.
