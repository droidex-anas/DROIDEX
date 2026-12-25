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

An icon takes the colour of the text beside it: `text-secondary` at rest, `text` on hover or when selected, `text-muted` for folders and for files with no language mark. Colour appears on an icon in four cases only:

| Case | Colour | Where |
| --- | --- | --- |
| Status | `success`, `warning`, `danger`, `accent` | A check, an alert, a session's activity glyph, a pull request's state. Always beside a word. |
| Identity mark | `visualize-mark` | The Visualize icon keeps its hue wherever it sits. A skill has no icon: it reads as its slash name in `skill` blue. Adding a mark to this list is a design decision. |
| Language mark | `accent`, `warning`, `success`, `danger` | A file's language in a file tree or a diff. One tone per language, set in `FileTypeIcon`. |
| Format mark | `danger`, `success`, `link`, `warning` | A PDF, a sheet, a document and a deck, in that order, wherever the file is shown. Every other format is `text-muted`. Set in `FileMark`. |

A subagent's pixel creature is an avatar, not an icon, and keeps its own colour.

## Chats

Every chat icon is the same bubble, the DROIDEX block with its tail drawn out of one corner: `Chat`, `ChatText` (a written message) and `SideChat`. Starting a chat is `SquarePen`. The one exception to the shape is `ChatPlus`, the round bubble with a plus: it is the quick chat with no workspace, beside New chat in the sidebar, and nothing else.

## Files and folders

A file wears the published mark of its language or tool, so a TypeScript file reads as TypeScript before the name is read. The marks are solid shapes in `languages.tsx`, each in one tone. Any other file wears its format mark: the top of a sheet over the letters of its format (`PDF`, `XLS`, `ZIP`), drawn by `FileMark`. The letters stand under the open sheet, never inside it. A video and a sound keep their glyph, a picture has its letters too (`PNG`, `JPG`), and a file whose name gives no short format is a plain `File`.

| Kind | Icon |
| --- | --- |
| TypeScript, React, JavaScript | `TypeScript`, `ReactMark`, `JavaScript` |
| HTML, CSS | `Html`, `Css` |
| Python, Rust, shell | `Python`, `Rust`, `Shell` |
| JSON, package manifest | `Json`, `Npm` |
| Markdown | `Markdown` |
| Dockerfile, `.env` | `Docker`, `Dotenv` |
| Configuration | `SlidersHorizontal` |
| Video, sound | `Video`, `Music` |
| Picture, PDF, document, sheet, deck, archive, any other format | `FileMark` |
| No format in the name | `File` |

Documents sit on the sheet: a page with one corner cut and no fold line. `FileDiff`, `FileSearch` and `Files` are drawn on it too.

Folders are `Folder` and `FolderOpen`, with filled twins. Both carry the soft tone so that folders stand apart from files in a tree. Use the separate `FolderPlus` action for Add workspace. Its plus sits in the open corner. Keep the existing tree and workspace glyphs unchanged.

Use `StickyNote` for notes and files without a thumbnail. Keep real previews when available. `Picture`, a photo print, means images as a kind, and `Pictures` a group of them. An image that is gone or failed to load is `MissingPicture`, a blank print, with words beside it: never a crossed-out icon.

## Not drawn

- **No robot heads.** An agent is never a face with an antenna. The Agents and Subagents panes are named in words, with no icon, and a subagent's identity is its pixel creature.
- **No marks inside a folder.**
- **No paper plane.** Sending is the straight arrow the composer uses, `ArrowUp`.

## Adding an icon

1. Check the gallery for an icon that already carries the meaning.
2. Draw the new glyph in the matching file under `packages/icons/src/`, reusing the shared shapes there (`SHEET`, `FOLDER`, `CHAT`, `RING`).
3. Add its meaning to `packages/icons/tools/meanings.mjs`.
4. Run `npm --prefix packages/icons run test`. It rebuilds the SVG files and the gallery.
5. Look at it at 13px and 14px in both themes before using it.

## Design

Use `DesignCanvas` for Design in the composer, sidebar, tabs, canvas switcher and Library. Two curved petals and two circles form an X. Use `DesignCanvasFilled` for the selected product and design artifacts. Keep `Palette` for colour and theme controls, `Frame` for an artboard, and `Component` for reusable components.

## Compact rows and progress

Check at 13px and 14px in both themes. Keep the check column reserved across
choices, including unselected rows. Use `Check` for selection, `CircleCheck`
for completion and `CircleCheckFilled` for a settled task. The filled mark
has a transparent cutout so it works on every surface.

Use `Queued` for the queue, `Clock` for time, `CircleDashed` for pending
steps and `Spinner` for work in progress. Its gap brightens gently as it
turns. Reduced motion keeps the two arcs still.

Use `History` for past events and `Automation` for scheduled actions. Keep DroidProxy text-only.

Use `Laptop` for the local checkout and `Environment` for its runtime. Use `GitCommit` for commits, `ArrowUp` for push and `GitPullRequestCreate` to open a pull request.

Use `Worktree` for an isolated checkout, `GitBranch` for a branch and
`Folder` or `FolderOpen` for a workspace. `ExternalLink` opens a destination
outside DROIDEX. `Link` represents the URL itself.

## Proposed, not yet adopted

Five wider, rounded cursors for computer use sit in this folder for review: `cursor`, `cursor-filled`, `cursor-duo`, `cursor-click` and `cursor-select`. The board uses its own rounded `MousePointer` and `MousePointerSquareDashed`.

## Compact preview

![Compact glyphs at 13px in dark mode and 14px in light mode](./compact.png)

Settings shows how the icon column aligns across themes, including the text-only DroidProxy row.

![Dark settings navigation](./settings-dark.png)
![Light settings navigation](./settings-light.png)
