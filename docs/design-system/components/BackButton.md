# BackButton

The way back out of a detail view: an open document, a pull request, one agent in a list of agents.

- **One arrow**: the `ArrowLeft` icon in a `control-sm` ghost button, first in the view's top row. Never a chevron, which opens and folds things, and never a text link.
- **In a full view** it names where it leads: "Library", "Pull requests". Its padding hangs, so the arrow starts on the view's content edge.
- **In a pane** the arrow stands alone before the name of what is open.
- Its tip says "Back to" and the place, with the key when one does the same.
- A page inside a page, such as a Library folder, uses its title as a breadcrumb instead.
- Leaving a whole mode, as Settings does, is a sidebar [row](PanelRow.md) with the same arrow, where the sidebar's first row stands.

Implemented by `BackButton` in `src/components/ui/BackButton.tsx`.
