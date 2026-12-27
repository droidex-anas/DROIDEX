# AttachmentCard

What a prompt carries besides its words: files, videos, Library files, pictures and long pasted text. Each wears the same card in the composer and above the sent message, so a thing looks the same before and after it is sent.

- **File card**: 128px wide, `radius-xl`. 128px tall. A preview 96px tall fills the top edge to edge, then one `label` line with the file's mark at `icon-md` and the name, cut at its end because the mark already says the format.
- **Preview**: a PDF, a Word file or a deck shows its first page, a sheet its first rows, a text or code file its first lines at a size that can be read, a video its poster with a play mark. A web page, whose markup is not what it looks like, and a file with nothing to draw show their own mark at `control-md`, never a grey stand-in. The Library's cards use the same previews.
- **Canvas**: two or more designs of one canvas share one card, with the canvas's cover, its name and how many designs came along; the tooltip names them. One design wears its own card.
- **Picture**: the picture itself fills a card of the same size, with no name line; its name is the tooltip and the accessible name.
- **Pasted text**: 240px wide, its first line in `body` over "Pasted · 120 lines" in `caption`. A paste of 25 lines or 2,000 characters becomes a card; a shorter one stays in the draft. One endless line is measured by its size instead.
- **Quote**: one line inside the composer, over the words, on `text` at 5% with `radius-md`: the quoted words cut to the line, "With reply" in `caption` when it has one, and a remove button that always shows. Pressing it opens its reply. Dragging over words in a chat brings up a Quote button centred above them, or under them where there is no room; a double click does not; the box it opens stays put while the chat scrolls, a press elsewhere keeps what was written, and Escape drops it. Several stack, and scroll past four. In the sent message a quote with a reply is one bubble, the quoted words on their own tone over the reply; a quote alone is a `surface` card.
- **Surface**: `surface` with `shadow-sm` in the light theme, `text` at 5% in the dark one, and one step more under the pointer (`CHIP_SURFACE`). No outline.
- **Row**: `space-2` apart above the draft, or right-aligned above the sent bubble. A composer row longer than the composer scrolls sideways with a faded edge instead of stacking over the chat, and brings what was just added into view.
- **Open**: a click opens a file in the [File tab](FileViewer.md) beside the chat and a picture at full size over the page. A draft's own pictures can be cropped there. A pasted text opens in a dialog and is edited there while it is a draft, with "Move to prompt" to put it back among the words; sent, it only reads.
- **Remove**: a round badge on the top right corner, shown on hover, on keyboard focus, and always on a touch screen. Its hit area reaches past the badge. Focus then goes back to the draft.
- **Waiting prompts** (queued and scheduled) name the same things on one line as row chips: a 12px icon and `caption` text on `active`, never the block the agent reads.

The mark is specified in [the icon guide](../icons/README.md#files-and-folders).

Implemented by `FileMark` and `FileThumb` in `src/components/files/`, `AttachmentCard`, `FileCard`, `ImageChip`, `PastedTextChip`, `ChipRow`, `ComposerQuotes`, `QuoteReply` and `RowChip` in `src/components/composer/`, and `LibraryCardPreview` and `LibraryFileThumb` in `src/features/library/`.
