# File viewer

What a file or a picture opened from a chat looks like. A file opens in one **File** tab beside the chat, never over it, so the words about a file and the file stay on screen together. Opening another one shows it in the same tab.

A picture is mostly a quick look, so it opens at full size over the page, and Escape or a press beside it puts you back where you were. The side panel icon, last on its bar, moves it to the File tab, with the pictures opened along with it and at the one on screen. The picture itself travels there; under reduced motion it is just there.

- **Header**: a [PanelHeader](PanelHeader.md) with the file's [mark](../icons/README.md#files-and-folders), its name, and its kind and size in `caption`. Show in folder, then Expand, which gives the file the whole content row.
- **Ground**: the pane's own `bg`. A page or a picture lies on it with `radius-md` and `shadow-sm`; nothing else frames it.
- **Bar**: the floating bar of [Board](Board.md), centred 16px above the bottom edge. It holds only what this file can do: step ("2 of 6"), zoom, copy, save.
- **Picture**: fitted to the pane. A pinch, + and − zoom towards the pointer or the middle, a drag moves it, a double click goes between fit and 2x, 0 fits it again. ← and → step through pictures opened together. The readout is in the picture's own pixels, so 100% is actual size.
- **PDF**: every page in one scroll, as wide as the pane up to 860px, drawn at the screen's own sharpness and only while near it. The bar follows the page being read.
- **Sheet, document, text, code, recording**: the Files pane's own views, so a file looks the same wherever it is opened. A limit on rows is said only when it cut something.
- **No preview**: the file's mark at `control-md`, what is wrong in one line, and nothing else.
- **No chat**, such as a prompt not sent yet or over the Bot's: a file has the same views in a dialog, and a picture has no side panel icon.

A table, a design or a change from the Library keeps its own full-size surface.

Implemented by `FilePane`, `FileViewer`, `ImageStage`, `pictureFlight`, `PdfPreview`, `stageControls` and `OpenedFilesHost` in `src/components/files/`, with `ImageLightbox` in `src/components/media/` and `FloatingBar` in `src/components/ui/`.
