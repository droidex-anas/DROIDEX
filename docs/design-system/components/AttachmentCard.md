# AttachmentCard

What a prompt carries besides its words: files, videos, Library files, pictures and long pasted text. Each wears the same card in the composer and above the sent message, so a thing looks the same before and after it is sent.

- **File card**: 128px wide, `radius-xl`. A preview 80px tall on top (a document's first page, a video's poster with a play mark, else the kind's icon at 28px), then one `label` line with the `icon-sm` kind icon and the name. A long name is cut before its extension. Only a PDF's icon keeps a colour.
- **Picture**: the picture itself fills a card of the same size, with no name line; its name is the tooltip and the accessible name.
- **Pasted text**: 240px wide, its first line in `body` over "Pasted · 120 lines" in `caption`. A paste of 100 lines or 10,000 characters becomes a card; a shorter one stays in the draft. One endless line is measured by its size instead.
- **Quote**: one line inside the composer, over the words, on `text` at 5% with `radius-md`: the quoted words cut to the line, "With reply" in `caption` when it has one, and a remove button that always shows. Pressing it opens its reply. Dragging over words in a chat brings up a Quote button centred above them, or under them where there is no room; a double click does not; the box it opens stays put while the chat scrolls, a press elsewhere keeps what was written, and Escape drops it. Several stack, and scroll past four. In the sent message a quote with a reply is one bubble, the quoted words on their own tone over the reply; a quote alone is a `surface` card.
- **Surface**: `surface` with `shadow-sm` in the light theme, `text` at 5% in the dark one, and one step more under the pointer (`CHIP_SURFACE`). No outline.
- **Row**: `space-2` apart above the draft, or right-aligned above the sent bubble. A composer row longer than the composer scrolls sideways with a faded edge instead of stacking over the chat, and brings what was just added into view.
- **Open**: a click opens the thing in its viewer. A pasted text opens in a dialog and is edited there while it is a draft, with "Move to prompt" to put it back among the words; sent, it only reads.
- **Remove**: a round badge on the top right corner, shown on hover, on keyboard focus, and always on a touch screen. Its hit area reaches past the badge. Focus then goes back to the draft.
- **Waiting prompts** (queued and scheduled) name the same things on one line as row chips: a 12px icon and `caption` text on `active`, never the block the agent reads.

Implemented by `AttachmentCard`, `FileCard`, `ImageChip`, `PastedTextChip`, `ChipRow`, `ComposerQuotes`, `QuoteReply` and `RowChip` in `src/components/composer/`, and `LibraryCardPreview` in `src/features/library/`.
