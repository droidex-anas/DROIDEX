# TranscriptRow

The one anatomy every step of an agent's work shares in the transcript: a command, a tool call, a search, a fetch, a skill, an answered question, a thought, an edit, a group of steps, a sub-agent.

- **Row**: one `body` line, `space-1.5` between its parts. The verb (Ran, Searched web, Fetched) is `text-secondary`, or the `shimmer-text` sweep in medium weight while it runs; the object (the command, query or URL) is `text-muted` and truncates first. A collapsible row is a full-width button whose whole line toggles it, with the trailing [disclosure chevron](../rules.md#hit-areas-and-click-distance) right after the label.
- **Trailing column**: counts, sizes and a row-level status end on the row's right edge, so every row's numbers line up down the transcript. A tool's Error or Interrupted tag stays beside its label.
- **Body**: what a row opens onto starts `space-1.5` below it and hangs `space-5` in (under the label on a row that leads with an icon), and opens with the transcript's expand motion. Output sits in a [ToolPanel](ToolPanel.md).
- **Parts**: `RowToggle` (a collapsible row), `RowLine` (a row that only reads, or holds its own buttons), `RowVerb` (`live` for the running sweep), `RowObject`, `RowEnd` (the trailing column) and `RowBody`.

- **One look per call**: a call reads the same live, in history, inside a group and inside a script. Never give a list of steps rows of its own.
- **Files are chips**: a run of reads and searches is one row ("Read 3 files", "Searched …", "Explored 5 files") with a chip per file. A file is one chip and counts once, however many calls named it. Full paths belong in a hover.
- **No raw text**: the row says what happened in words. Tool arguments, ids and notes written for the agent never show as the row. An output with no call to belong to is not shown.

Use `Activity` for mixed work, `SquareTerminal` for commands, `Plan` for plan updates and `Globe` for fetches. Count distinct image paths in an image-only group. Show `Picture` for one or `Pictures` for several. Failed and interrupted reads keep their status and skip the “Viewed” summary.

## Card header

The transcript's cards (the spec, the turn's changes) sit on a flat [Card](Card.md) and open with one header row.

- `space-3` × `space-2` padding, `space-2` gap. A leading `icon-sm` chevron in `text-muted` turns a quarter when open; the title is `body-strong`, `text-primary` for content such as a spec's name and `text-secondary` (`quiet`) for a fixed name such as "Changes"; meta (counts, totals) is `caption` in tabular `text-muted` on the trailing edge, `space-2.5` apart.
- The toggle takes the `elevated` hover fill at 40%. An action beside it, such as "Read spec", sits outside the toggle with its own hover, so the lit shape is always what the click opens.
- The body pads itself.

Implemented by the row parts in `src/components/transcript/row.tsx` and `CardHeader` in `src/components/transcript/CardHeader.tsx`.
