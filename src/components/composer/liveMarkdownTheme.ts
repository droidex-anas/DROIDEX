// How live markdown looks where it is written. The class names come from
// liveMarkdownDecorations. markdownStyles is the shared half — the composer's
// field and a note's in-place editor both use it; composerField is the
// composer's own geometry. Headings step down one rung from the transcript
// scale (`heading`/`prose`) to fit compact draft boxes cleanly.

import { EditorView } from '@codemirror/view';

const MONO = 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace';

// Tints are mixed from the text colour rather than white so they hold up on
// light themes as well as dark ones.
const textTint = (pct: number) => `color-mix(in srgb, var(--text) ${String(pct)}%, transparent)`;

const FIELD_EASE = '240ms var(--ease-smooth-out)';

export const markdownStyles = EditorView.theme({
  '&.cm-focused': { outline: 'none' },
  '.cm-scroller': { fontFamily: 'inherit', scrollbarGutter: 'stable' },
  '.cm-content': { caretColor: 'var(--accent)' },
  // CodeMirror ships a fixed #888 placeholder, which is unreadable on a light
  // canvas; the muted token is derived to stay legible in either scheme.
  '.cm-placeholder': { color: 'var(--text-muted)' },
  // CodeMirror pulls its caret half a hairline left; a 2px bar starts at the
  // gap instead so it does not touch the glyph before it.
  '.cm-cursor, .cm-dropCursor': {
    borderLeftColor: 'var(--accent)',
    borderLeftWidth: '2px',
    borderRadius: '1px',
    marginLeft: '0',
  },
  // CodeMirror blinks with a hard on/off step; easing it makes the caret fade.
  // The selector matches the path CodeMirror sets its animation on.
  '&.cm-focused > .cm-scroller > .cm-cursorLayer': { animationTimingFunction: 'ease-in-out' },
  // Keep native ::selection consistent with the rest of DROIDEX.
  '.cm-content ::selection': {
    backgroundColor: 'color-mix(in srgb, var(--accent) 22%, transparent)',
  },
  '.cm-md-strong': { fontWeight: '600' },
  '.cm-md-em': { fontStyle: 'italic' },
  '.cm-md-strike': { textDecoration: 'line-through', opacity: '0.65' },
  // Links read by colour, as in the transcript; the underline shows on hover.
  '.cm-md-link, .cm-md-url': {
    color: 'var(--link)',
    textDecoration: 'underline',
    textDecorationColor: 'transparent',
    textUnderlineOffset: '2px',
    cursor: 'pointer',
  },
  '.cm-md-link:hover, .cm-md-url:hover': { textDecorationColor: 'currentColor' },
  '.cm-md-h1': {
    fontSize: 'var(--font-size-heading)',
    fontWeight: '600',
    lineHeight: 'var(--line-height-heading)',
  },
  '.cm-md-h2': {
    fontSize: 'var(--font-size-prose)',
    fontWeight: '600',
    lineHeight: 'var(--line-height-prose)',
  },
  '.cm-md-h3': {
    fontSize: 'var(--font-size-prose)',
    fontWeight: '600',
    lineHeight: 'var(--line-height-prose)',
  },
  '.cm-md-h4, .cm-md-h5, .cm-md-h6': { fontWeight: '600' },
  '.cm-md-quote': {
    color: 'var(--text-secondary)',
    fontStyle: 'italic',
    borderLeft: '2px solid var(--divider-strong)',
    paddingLeft: '8px',
  },
  '.cm-md-codeline': {
    fontFamily: MONO,
    fontSize: 'var(--code-font-size)',
    background: textTint(4),
  },
  '.cm-md-fence': { color: 'var(--text-muted)' },
  // A block marker showing on the caret's own line: visible enough to see and
  // delete, quiet enough that the content still reads as the message.
  '.cm-md-marker': { color: 'var(--text-muted)', fontWeight: '400' },
  // Bullets and numbers sit back in the muted tone, as rendered lists draw them.
  '.cm-md-listmark': { color: 'var(--text-muted)' },
  '.cm-md-task': { color: 'var(--text-muted)' },
  '.cm-md-task-done': { color: 'var(--accent)', fontWeight: '600' },
  // Monospace keeps a table's pipes in a column while it is being edited; away
  // from the caret the block is drawn as the table it will become.
  '.cm-md-table': { fontFamily: MONO, fontSize: 'var(--code-font-size)' },
  '.cm-md-tablehead': { fontWeight: '600' },
  '.cm-md-tableframe': {
    position: 'relative',
    margin: '10px 0',
    maxWidth: '100%',
    borderRadius: '10px',
    background: 'var(--surface)',
    overflow: 'hidden',
    userSelect: 'text',
    WebkitUserSelect: 'text',
  },
  '.cm-md-tablescroll': {
    maxWidth: '100%',
    overflowX: 'auto',
  },
  '.cm-md-table-copy': {
    position: 'absolute',
    top: '6px',
    right: '6px',
    zIndex: '2',
    padding: '2px 8px',
    borderRadius: '6px',
    fontSize: 'var(--font-size-caption)',
    lineHeight: 'var(--line-height-caption)',
    fontWeight: '500',
    color: 'var(--text-muted)',
    background: 'var(--elevated)',
    border: 'none',
    cursor: 'pointer',
    userSelect: 'none',
    WebkitUserSelect: 'none',
    opacity: '0',
    transition: 'opacity 140ms ease-out, color 140ms ease-out',
  },
  '.cm-md-tableframe:hover .cm-md-table-copy, .cm-md-table-copy:focus-visible': {
    opacity: '1',
    // Not for a pointer only passing over the table.
    transitionDelay: '300ms',
  },
  '.cm-md-table-copy:hover': {
    color: 'var(--text)',
  },
  '.cm-md-tableframe table': {
    minWidth: '100%',
    borderCollapse: 'collapse',
    fontSize: 'calc(var(--font-size-body) * var(--doc-scale, 1))',
    lineHeight: '1.5',
  },
  '.cm-md-tableframe th, .cm-md-tableframe td': {
    outline: 'none',
    cursor: 'text',
  },
  '.cm-md-tableframe th[contenteditable="true"]:focus, .cm-md-tableframe td[contenteditable="true"]:focus':
    {
      background: 'color-mix(in srgb, var(--accent) 10%, transparent)',
    },
  '.cm-md-tableframe th': {
    padding: '7px 12px',
    textAlign: 'left',
    fontWeight: '600',
    whiteSpace: 'nowrap',
    color: 'var(--text)',
    background: 'var(--elevated)',
    borderBottom: '1px solid var(--divider)',
  },
  '.cm-md-tableframe td': {
    padding: '7px 12px',
    verticalAlign: 'top',
    color: 'var(--text-secondary)',
    borderTop: '1px solid var(--divider)',
  },
  '.cm-md-tableframe tbody tr:hover': {
    background: 'color-mix(in srgb, var(--elevated) 55%, transparent)',
  },
  '.cm-md-hr': {
    display: 'inline-block',
    width: '90%',
    height: '2px',
    background: 'var(--divider-strong)',
    borderRadius: '1px',
    verticalAlign: 'middle',
  },
});

const composerField = EditorView.theme({
  // The foot is room under the draft for the + and the send, outside the
  // scroller so a long draft never runs under them; every part eases, so the
  // first send closes the field up. A phone caps the draft at five lines.
  '&': {
    fontSize: 'var(--font-size-prose)',
    minHeight: 'var(--composer-min-height)',
    maxHeight: 'var(--composer-max-height, 200px)',
    paddingBottom: 'var(--composer-foot)',
    transition: `min-height ${FIELD_EASE}, padding ${FIELD_EASE}`,
  },
  '.cm-scroller': {
    lineHeight: 'var(--line-height-prose)',
    overflow: 'auto',
    maskImage: 'var(--composer-scroll-mask, none)',
  },
  '.cm-content': {
    padding:
      'var(--composer-pad) var(--composer-trail) var(--composer-pad) calc(var(--composer-lead) + var(--composer-indent, 0px))',
    transition: `padding ${FIELD_EASE}`,
  },
  // One line in any width, so the field keeps its height from the first letter on.
  '.cm-placeholder': {
    width: '0',
    minWidth: '100%',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'pre',
  },
});

export const liveMarkdownTheme = [composerField, markdownStyles];
