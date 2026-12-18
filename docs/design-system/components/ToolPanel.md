# ToolPanel

The inset panel a transcript row opens onto: a command's output, a tool's input and result, an answered question, a diff, a fetched page.

- `radius-lg`, overflow clipped, no border and no shadow: the tone step alone sets it off the transcript.
- **Tone** sets the fill: `neutral` (`elevated` at 50%, the default) for a tool call's input and output, `quiet` (`elevated` at 30%) for a fetched page that should recede, `recessed` (`bg` at 50%) for raw output that could not be parsed, and `danger` (`danger-soft`) for an error.
- **Padding**: `space-3.5` × `space-2.5`. `flush` leaves the inset to content that pads itself, such as diff lines or the install log.
- **ToolOutput** is the captured text inside a panel: `code` text, wrapped, held to 224px by the surrounding `ToolScroll`. Its tone sets the text colour, `muted` by default, `faint` (muted at 80%) on a `recessed` panel, `danger` on a `danger` panel. It always sets one, because `text-code` also names the code fill colour. A `command` the user is asked to approve keeps its own lines instead: it scrolls sideways, and up and down after 128px (about six lines).
- The panel sits under its row's label column through [TranscriptRow](TranscriptRow.md)'s `RowBody`. Keep output summarized and let people expand it.
- Open tool details, commands, scripts and stray output all scroll inside one 224px `ToolScroll` region. Generic arguments and results each preview up to four fields, prioritizing names, request text and outcomes. Long values scroll after three lines, and **Show more** reveals additional fields inside the same region.

Implemented by `ToolPanel` and `ToolOutput` in `src/components/transcript/row.tsx`.
