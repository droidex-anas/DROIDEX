# Page

The frame of a screen that fills the main area on its own, such as Automations, Projects, Pull requests or a Settings page. It puts the title on the same line and the content on the same edges on every one of them ([Frame](../rules.md#frame)).

- **Shell**: the 44px window strip on top, outside the scroller, then a scroller with `space-8` sides, `space-3` above the content and `space-10` below it. The scrollbar gutter is reserved on both edges, so the column stays centred.
- **Column**: centred, at one of two measures. `reading` (672, `max-w-page-reading`) for screens read top to bottom, `wide` (960, `max-w-page-wide`) for lists to scan. Pick one per screen and keep it in every state of that screen, the empty one included.
- **Header**: the page title in `heading` and `text`, 48px below the top of the main area. A short description, a line or two of `body` in `text-muted`, under it, `space-1` apart. Actions sit on the right, centred on the title's line whatever their height, `space-2` apart, with at most one primary. A short tag such as a status badge or "Beta" may follow the title on its baseline. The body starts `space-6` below the header.
- **A view with its own controls**, such as an open document or pull request, has no page title. It opens with a `WindowBar` instead: the 44px window strip, level with the sidebar's wordmark, starting with a [BackButton](BackButton.md). It is the drag strip, and it clears the window controls when the sidebar is hidden.
- **A bar with page actions only**, as Profile has, takes the strip through `Page`'s `bar`: its actions sit at the end of the window strip and stay in view while the page scrolls.
- **No lines**: no divider under the header and no card around the page. Sections on the page separate by `space-6` to `space-8`.
- The consumer provides the title, description, actions and body, and picks the measure.

Implemented by `Page` and `PageHeader` in `src/components/ui/Page.tsx`, and `WindowBar` in `src/components/ui/WindowBar.tsx`.
