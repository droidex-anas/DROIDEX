// How live markdown looks where it is written. The class names come from
// liveMarkdownDecorations. markdownStyles is the shared half — the composer's
// field and a note's in-place editor both use it; composerField is the
// composer's own geometry. Headings step down one rung from the transcript
// scale (`heading`/`subheading`/`body-lg`) to fit compact draft boxes cleanly.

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
  // CodeMirror's own focused-selection rule walks the whole layer path, so the
  // themed tint has to match that path to beat its default lavender.
  '.cm-selectionBackground, &.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground':
    { backgroundColor: textTint(14) },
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
    fontSize: 'var(--font-size-subheading)',
    fontWeight: '600',
    lineHeight: 'var(--line-height-subheading)',
  },
  '.cm-md-h3': {
    fontSize: 'var(--font-size-body-lg)',
    fontWeight: '600',
    lineHeight: 'var(--line-height-body-lg)',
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
  '.cm-md-listmark': { color: 'var(--accent)', fontWeight: '600' },
  '.cm-md-task': { color: 'var(--text-muted)' },
  '.cm-md-task-done': { color: 'var(--accent)', fontWeight: '600' },
  // Monospace keeps a table's pipes in a column while it is being edited; away
  // from the caret the block is drawn as the table it will become.
  '.cm-md-table': { fontFamily: MONO, fontSize: 'var(--code-font-size)' },
  '.cm-md-tablehead': { fontWeight: '600' },
  '.cm-md-tableframe': {
    margin: '6px 0',
    maxWidth: '100%',
    overflowX: 'auto',
    border: '1px solid var(--divider-strong)',
    borderRadius: '10px',
    cursor: 'text',
    padding: '1px',
  },
  '.cm-md-tableframe table': {
    minWidth: '100%',
    borderCollapse: 'collapse',
    fontSize: 'var(--font-size-body)',
  },
  '.cm-md-tableframe th, .cm-md-tableframe td': { outline: 'none' },
  '.cm-md-tableframe th:focus, .cm-md-tableframe td:focus': {
    background: 'color-mix(in srgb, var(--link) 14%, transparent)',
  },
  '.cm-md-tableframe th': {
    padding: '5px 10px',
    textAlign: 'left',
    fontWeight: '600',
    whiteSpace: 'nowrap',
    color: 'var(--text)',
    background: textTint(4),
    borderBottom: '1px solid var(--divider-strong)',
  },
  '.cm-md-tableframe td': {
    padding: '5px 10px',
    verticalAlign: 'top',
    color: 'var(--text-secondary)',
    borderTop: '1px solid var(--divider)',
  },
  '.cm-md-tableframe tbody tr:nth-child(even)': { background: textTint(2) },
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
    fontSize: 'var(--font-size-body-lg)',
    minHeight: 'var(--composer-min-height)',
    maxHeight: 'var(--composer-max-height, 200px)',
    paddingBottom: 'var(--composer-foot)',
    transition: `min-height ${FIELD_EASE}, padding ${FIELD_EASE}`,
  },
  '.cm-scroller': {
    lineHeight: 'var(--line-height-body-lg)',
    overflow: 'auto',
    maskImage: 'var(--composer-scroll-mask, none)',
  },
  '.cm-content': {
    padding:
      '16px var(--composer-trail) 16px calc(var(--composer-lead) + var(--composer-indent, 0px))',
    transition: `padding ${FIELD_EASE}`,
  },
});

export const liveMarkdownTheme = [composerField, markdownStyles];
