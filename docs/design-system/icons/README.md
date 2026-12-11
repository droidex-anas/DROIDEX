# Icons

Every icon in the app comes from `packages/icons`. The set is monochrome, drawn in one hand, and each icon stands for one thing. ESLint rejects imports from other icon sets in `src/`.

Browse the set with `npm --prefix packages/icons run dev`, or open `packages/icons/gallery/index.html`. Each icon is listed with its meaning.

## Drawing

- **Grid and line.** A 24px grid, a 1.75px line, round caps and joins, and about 3.5px of optical padding. The app shows icons at 16px (`icon-md`) and 14px (`icon-sm`), where the line lands near 1.1px and holds beside 13px text.
- **Shape.** Soft, continuous corners and plump silhouettes: the sheet, the folder, the window, and the chat bubble all share the same corner. One idea per icon. If a detail does not survive at 14px, leave it out.
- **Soft tone.** One 20% fill of the icon's own colour marks the body of a thing that holds other things: a folder, a project's flag, the front bubble of a side chat. It is a tone, not a colour, and it is never used to decorate.
- **Language marks.** The one exception to the line: a language or tool's published mark is a solid shape, drawn as its owner draws it, and is used only as a file's icon.
- **Filled twins.** An icon gets a `Filled` twin only when it has a selected state or is an identity mark. The twin has its own geometry, with details cut out as transparent holes.

## One icon, one meaning

`packages/icons/tools/meanings.mjs` records what each icon stands for, and the package test fails when an icon has no meaning or two icons share one. Use an icon only for its meaning. When nothing fits, use the word alone: a plain label such as "Agents" or "Subagents" is cleaner than an unclear icon. Draw a new icon only when a clear drawing exists, and never borrow a near miss.

## Names

- **A thing in DROIDEX is named for the thing:** `Chat`, `SideChat`, `Skill`, `Project`, `Automation`, `Worktree`, `Changes`.
- **A general glyph is named for what it shows, family word first:** `CircleCheck`, `ChatText`, `FileText`, `FolderOpen`, `GitPullRequest`, `SquareTerminal`.
- Exports are PascalCase and SVG files are kebab-case (`FileText`, `file-text.svg`). A filled twin adds `Filled`. No name ends in `Icon`.

## Colour

An icon takes the colour of the text beside it: `text-secondary` at rest, `text` on hover or when selected, `text-muted` for folders and for files with no language mark. Colour appears on an icon in three cases only:

| Case | Colour | Where |
| --- | --- | --- |
| Status | `success`, `warning`, `danger`, `accent` | A check, an alert, a session's activity glyph, a pull request's state. Always beside a word. |
| Identity mark | `skill-mark`, `visualize-mark` | The Skill and Visualize icons keep their hue wherever they sit. Adding a mark to this list is a design decision. |
| Language mark | `accent`, `warning`, `success`, `danger` | A file's language or kind in a file tree, a diff or a file card. One tone per kind, set in `FileTypeIcon`. |

A subagent's pixel creature is an avatar, not an icon, and keeps its own colour.

## Chats

Every chat icon is the same bubble, the DROIDEX block with its tail drawn out of one corner: `Chat`, `ChatText` (a written message) and `SideChat`. Starting a chat is `SquarePen`. The one exception to the shape is `ChatPlus`, the round bubble with a plus: it is the quick chat with no workspace, beside New chat in the sidebar, and nothing else.

## Files and folders

A file wears the published mark of its language or tool, so a TypeScript file reads as TypeScript before the name is read. The marks are solid shapes in `languages.tsx`, each in one tone. A kind with no mark of its own uses a DROIDEX glyph in the muted tone.

| Kind | Icon |
| --- | --- |
| TypeScript, React, JavaScript | `TypeScript`, `ReactMark`, `JavaScript` |
| HTML, CSS | `Html`, `Css` |
| Python, Rust, shell | `Python`, `Rust`, `Shell` |
| JSON, package manifest | `Json`, `Npm` |
| Markdown | `Markdown` |
| Dockerfile, `.env` | `Docker`, `Dotenv` |
| Configuration | `SlidersHorizontal` |
| Picture, spreadsheet, archive | `Picture`, `Table`, `Archive` |
| Text, PDF | `FileText` |
| Anything else | `File` |

Documents sit on the sheet: a page with one corner cut and no fold line. `FileDiff`, `FileSearch` and `Files` are drawn on it too.

Folders are `Folder` and `FolderOpen`, with filled twins. Both carry the soft tone so that folders stand apart from files in a tree. Nothing is drawn inside a folder: adding one is `Plus`, removing one is `Minus`.

## Not drawn

- **No robot heads.** An agent is never a face with an antenna. The Agents and Subagents panes are named in words, with no icon, and a subagent's identity is its pixel creature.
- **No marks inside a folder.**
- **No paper plane.** Sending is the straight arrow the composer uses, `ArrowUp`.

## Adding an icon

1. Check the gallery for an icon that already carries the meaning.
2. Draw the new glyph in the matching file under `packages/icons/src/`, reusing the shared shapes there (`SHEET`, `FOLDER`, `CHAT`, `RING`).
3. Add its meaning to `packages/icons/tools/meanings.mjs`.
4. Run `npm --prefix packages/icons run test`. It rebuilds the SVG files and the gallery.
5. Look at it at 14px in both themes before using it.

## Still shared between meanings

These icons are still used for more than one thing in the app and get their own glyphs as their surfaces are cleaned up:

- `Clock` marks a scheduled time and also a queued status.
- `LayoutTemplate` marks the Canvas tool, a spec, and canvas states, frames and layers.
- `ChatText` stands for a prompt, a note and a comment.
- `Component` and `Sketch` each appear in the composer, the session list and the canvas.

## Proposed, not yet adopted

Five wider, rounded cursors for computer use sit in this folder for review: `cursor`, `cursor-filled`, `cursor-duo`, `cursor-click` and `cursor-select`. `MousePointer` and `ComputerUse` stay until they are approved.
