# TranscriptRow

The one anatomy every step of an agent's work shares in the transcript: a command, a tool call, a search, a fetch, a skill, an answered question, a thought, an edit, a group of steps, a sub-agent.

- **Row**: one `body` line, `space-1.5` between its parts. The verb (Ran, Searched web, Fetched) is `text-secondary`, or the `shimmer-text` sweep in medium weight while it runs; the object (the command, query or URL) is `text-muted` and truncates first. A collapsible row is a full-width button whose whole line toggles it, with the trailing [disclosure chevron](../rules.md#hit-areas-and-click-distance) right after the label.
- **Trailing column**: counts, sizes and a row-level status end on the row's right edge, so every row's numbers line up down the transcript. A tool's Error or Interrupted tag stays beside its label.
- **Body**: what a row opens onto starts `space-1.5` below it and hangs `space-5` in (under the label on a row that leads with an icon), and opens with the transcript's expand motion. Output sits in a [ToolPanel](ToolPanel.md).
- **Parts**: `RowToggle` (a collapsible row), `RowLine` (a row that only reads, or holds its own buttons), `RowVerb` (`live` for the running sweep), `RowObject`, `RowEnd` (the trailing column) and `RowBody`.

Implemented by the row parts in `src/components/transcript/row.tsx`.
