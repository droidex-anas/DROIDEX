# ImageStrip

Pictures shown together: the images of one message, the screenshots a tool returned, the pictures a model made. They sit in one row of thumbnails of equal height instead of stacking down the transcript.

- **Tiles**: `sm` (96px tall) beside other content, `lg` (160px) when the pictures are the answer itself. Each keeps its own proportions up to a widest size, with `radius-lg` and `shadow-sm`, `space-2` apart. A picture still being made holds a square tile, and one that is gone says so in its place.
- **Row**: longer than the chat, it scrolls sideways with no scrollbar and a faded edge on the side with more.
- **Count**: with two or more, an "N images" pill sits on the bottom right corner and opens them all.
- **Keyboard**: the row is one Tab stop. ← and → move along it, Home and End jump to its ends, Enter opens the picture.
- **Viewer**: any tile or the count opens all of them over the page, at that picture, and from there they can go to the [File tab](FileViewer.md) beside the chat.
- **In Markdown**: pictures written one after another become one row. One picture alone keeps its full width, and pictures among words stay in their sentence.

Implemented by `ImageStrip` in `src/components/media/`. `remarkImageRuns` in `src/lib/` gathers the pictures of a reply.
