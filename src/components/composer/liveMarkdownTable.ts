// A GFM table in the draft, drawn as a real table and edited as one.
//
// At rest, cells are plain HTML <th>/<td> elements inside a contentEditable=false
// frame so drag-selecting across cells or copying with Cmd+C uses Chromium's
// native table selection without fighting separate editing hosts. Clicking a
// single cell without dragging activates contentEditable on that cell alone for
// inline editing, and blurring returns it to plain selectable markup. A cell
// shows its formatting at rest and its markdown while it is edited.

import { markdownLanguage } from '@codemirror/lang-markdown';
import { WidgetType } from '@codemirror/view';
import type { EditorView } from '@codemirror/view';
import { markdownHref } from '../../lib/linkPresentation';

export interface TableRows {
  header: string[];
  // Kept verbatim so column alignment (`:--`, `--:`) survives a cell edit.
  delimiter: string;
  body: string[][];
}

// `|` inside a cell is written `\|`; splitting has to respect that, and the
// escape is dropped once the cell is its own value.
function splitRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, '')
    .replace(/(?<!\\)\|$/, '')
    .split(/(?<!\\)\|/)
    .map((cell) => cell.trim().replace(/\\\|/g, '|'));
}

// The `| --- | :-- |` line that separates a header from its body, and marks the
// block as a table in the first place.
function isDelimiterRow(line: string): boolean {
  return /^\s*\|?(\s*:?-+:?\s*\|)*\s*:?-+:?\s*\|?\s*$/.test(line);
}

export function parseTableRows(source: string): TableRows | null {
  const lines = source.split('\n').filter((line) => line.trim() !== '');
  const delimiter = lines.findIndex(isDelimiterRow);
  if (delimiter < 1) return null;
  return {
    header: splitRow(lines[delimiter - 1]),
    delimiter: lines[delimiter].trim(),
    body: lines.slice(delimiter + 1).map(splitRow),
  };
}

// A cell's own text can contain the character that separates cells, and a
// newline would split the row in two, so both are neutralised on the way out.
function escapeCell(cell: string): string {
  return cell
    .replace(/\s+/g, ' ')
    .replace(/\|/g, String.raw`\|`)
    .trim();
}

function sameTable(a: TableRows, b: TableRows): boolean {
  const shown = [b.header, ...b.body];
  const rows = [a.header, ...a.body];
  return (
    a.header.length === b.header.length &&
    rows.length === shown.length &&
    rows.every((row, at) =>
      a.header.every(
        (_, column) => escapeCell(row[column] ?? '') === escapeCell(shown[at][column] ?? ''),
      ),
    )
  );
}

// The source with only the edited rows rewritten, so one changed cell does not
// respace a table that was lined up by hand.
function withRows(source: string, rows: TableRows): string {
  let row = 0;
  const cells = [rows.header, null, ...rows.body];
  return source
    .split('\n')
    .map((line) => {
      if (line.trim() === '') return line;
      const next = cells[row++];
      if (!next) return line;
      const before = splitRow(line);
      if (next.every((cell, column) => escapeCell(cell) === escapeCell(before[column] ?? '')))
        return line;
      const indent = /^\s*/.exec(line)?.[0] ?? '';
      const cellsOut = [...next, ...before.slice(next.length)];
      return `${indent}| ${cellsOut.map(escapeCell).join(' | ')} |`;
    })
    .join('\n');
}

const CELL_CLASS: Record<string, string> = {
  InlineCode: 'inline-code',
  StrongEmphasis: 'cm-md-strong',
  Emphasis: 'cm-md-em',
  Strikethrough: 'cm-md-strike',
};
const CELL_MARKS = new Set(['CodeMark', 'EmphasisMark', 'StrikethroughMark', 'LinkMark']);

type InlineNode = ReturnType<typeof markdownLanguage.parser.parse>['topNode'];

function appendInline(parent: HTMLElement, node: InlineNode, text: string): void {
  let at = node.from;
  for (let child = node.firstChild; child; child = child.nextSibling) {
    parent.append(text.slice(at, child.from));
    at = child.to;
    if (CELL_MARKS.has(child.name)) continue;
    const linked = child.name === 'Link' || child.name === 'Autolink';
    const url = child.name === 'URL' ? child : linked && child.getChild('URL');
    const address = url ? text.slice(url.from, url.to) : '';
    const href = markdownHref(address);
    if (href) {
      const link = document.createElement('a');
      link.href = href;
      link.className = 'cm-md-link';
      if (child.name === 'Link') {
        const close = child.getChildren('LinkMark')[1];
        link.textContent = text.slice(child.from + 1, close.from);
      } else {
        link.textContent = address;
      }
      parent.append(link);
      continue;
    }
    if (child.name in CELL_CLASS) {
      const span = document.createElement('span');
      span.className = CELL_CLASS[child.name];
      appendInline(span, child, text);
      parent.append(span);
      continue;
    }
    parent.append(text.slice(child.from, child.to));
  }
  parent.append(text.slice(at, node.to));
}

// What each cell at rest says in markdown, which its drawn text leaves out.
const cellSources = new WeakMap<Element, string>();

function showCell(cell: HTMLElement, text: string): void {
  cellSources.set(cell, text);
  cell.replaceChildren();
  const block = markdownLanguage.parser.parse(text).topNode.firstChild;
  // A cell holds inline text only; `- a` or `# a` in one is just those characters.
  if (block?.name === 'Paragraph' && !block.nextSibling) appendInline(cell, block, text);
  else cell.textContent = text;
}

function cellText(cell: Element): string {
  if (cell.hasAttribute('contenteditable')) return cell.textContent;
  return cellSources.get(cell) ?? cell.textContent;
}

function toTableTsv(rows: TableRows): string {
  const line = (cells: string[]) =>
    cells.map((cell) => cell.replace(/\s+/g, ' ').trim()).join('\t');
  return [line(rows.header), ...rows.body.map(line)].join('\n');
}

// Where each drawn table currently sits in the document. Editing a cell rewrites
// that span, and the span moves as the draft above it changes, so it is kept on
// the DOM node rather than captured by the listeners — which would go stale the
// moment the widget was replaced.
const widgetSpans = new WeakMap<HTMLElement, { from: number; to: number }>();

function readCells(frame: HTMLElement): string[][] {
  return [...frame.querySelectorAll('table tr')].map((row) => [...row.children].map(cellText));
}

function rowsFromDom(frame: HTMLElement, delimiter: string): TableRows | null {
  const rows = readCells(frame);
  if (rows.length === 0) return null;
  return { header: rows[0], delimiter, body: rows.slice(1) };
}

function closestCell(node: EventTarget | null, frame: HTMLElement): HTMLTableCellElement | null {
  if (!(node instanceof Node)) return null;
  const el = node instanceof HTMLElement ? node : node.parentElement;
  const cell = el?.closest('th, td');
  return cell instanceof HTMLTableCellElement && frame.contains(cell) ? cell : null;
}

function placeCaretAtEnd(cell: HTMLElement): void {
  const selection = window.getSelection();
  if (!selection) return;
  const range = document.createRange();
  range.selectNodeContents(cell);
  range.collapse(false);
  selection.removeAllRanges();
  selection.addRange(range);
}

export class TableWidget extends WidgetType {
  constructor(
    readonly rows: TableRows,
    readonly source: string,
    readonly from: number,
    readonly to: number,
  ) {
    super();
  }

  // Position is part of identity. A table that only moved — text typed above it
  // — has to pass through updateDOM, which is where its span is refreshed.
  eq(other: TableWidget) {
    return other.source === this.source && other.from === this.from;
  }

  // Cell edits have already changed this DOM — rebuilding it would drop the
  // caret mid-word — so the node is kept and only its span is refreshed.
  updateDOM(dom: HTMLElement) {
    const current = rowsFromDom(dom, this.rows.delimiter);
    if (!current || !sameTable(this.rows, current)) return false;
    widgetSpans.set(dom, { from: this.from, to: this.to });
    return true;
  }

  private writeBack(frame: HTMLElement, view: EditorView) {
    if (view.state.readOnly) return;
    const span = widgetSpans.get(frame);
    const rows = rowsFromDom(frame, this.rows.delimiter);
    if (!span || !rows) return;
    const source = view.state.doc.sliceString(span.from, span.to);
    const markdown = withRows(source, rows);
    if (markdown === source) return;

    const selection = window.getSelection();
    const caretNode = selection?.anchorNode ?? null;
    const caretOffset = selection?.anchorOffset ?? 0;

    view.dispatch({ changes: { from: span.from, to: span.to, insert: markdown } });

    if (!selection || !caretNode || !frame.contains(caretNode)) return;
    const range = document.createRange();
    const limit = caretNode.textContent?.length ?? caretOffset;
    range.setStart(caretNode, Math.min(caretOffset, limit));
    range.collapse(true);
    selection.removeAllRanges();
    selection.addRange(range);
  }

  toDOM(view: EditorView) {
    const frame = document.createElement('div');
    frame.className = 'cm-md-tableframe';
    frame.contentEditable = 'false';
    widgetSpans.set(frame, { from: this.from, to: this.to });

    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'cm-md-table-copy';
    copyBtn.textContent = 'Copy';
    copyBtn.setAttribute('aria-label', 'Copy table');
    let resetCopyTimer: number | null = null;
    copyBtn.addEventListener('mousedown', (event) => {
      event.preventDefault();
      event.stopPropagation();
    });
    copyBtn.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      const rows = rowsFromDom(frame, this.rows.delimiter) ?? this.rows;
      const text = toTableTsv(rows);
      void navigator.clipboard.writeText(text).then(() => {
        copyBtn.textContent = 'Copied';
        if (resetCopyTimer !== null) window.clearTimeout(resetCopyTimer);
        resetCopyTimer = window.setTimeout(() => {
          copyBtn.textContent = 'Copy';
          resetCopyTimer = null;
        }, 1400);
      });
    });

    const scroller = document.createElement('div');
    scroller.className = 'cm-md-tablescroll scrollbar-on-hover';

    const table = document.createElement('table');
    const fill = (cell: HTMLTableCellElement, text: string) => {
      showCell(cell, text);
      cell.spellcheck = false;
      return cell;
    };

    const head = table.createTHead().insertRow();
    for (const text of this.rows.header) {
      head.appendChild(fill(document.createElement('th'), text));
    }
    const body = table.createTBody();
    for (const row of this.rows.body) {
      const tr = body.insertRow();
      for (let column = 0; column < this.rows.header.length; column += 1) {
        fill(tr.insertCell(), row[column] ?? '');
      }
    }
    scroller.appendChild(table);
    frame.appendChild(scroller);
    frame.appendChild(copyBtn);

    let activeCell: HTMLTableCellElement | null = null;
    let pointerDown: { x: number; y: number; cell: HTMLTableCellElement | null } | null = null;

    const deactivateCell = (cell: HTMLTableCellElement | null) => {
      if (!cell) return;
      if (activeCell === cell) activeCell = null;
      this.writeBack(frame, view);
      const text = cell.textContent;
      cell.removeAttribute('contenteditable');
      showCell(cell, text);
    };

    const activateCell = (cell: HTMLTableCellElement, selectAll = false) => {
      if (view.state.readOnly) return;
      if (activeCell && activeCell !== cell) deactivateCell(activeCell);
      activeCell = cell;
      cell.textContent = cellText(cell);
      cell.contentEditable = 'true';
      cell.focus();
      if (selectAll) {
        const selection = window.getSelection();
        if (selection) {
          const range = document.createRange();
          range.selectNodeContents(cell);
          selection.removeAllRanges();
          selection.addRange(range);
        }
      } else {
        placeCaretAtEnd(cell);
      }
    };

    const allCells = () => [...table.querySelectorAll<HTMLTableCellElement>('th, td')];

    frame.addEventListener('mousedown', (event) => {
      if (event.target === copyBtn) return;
      // Clear any CodeMirror selection outside the table so CodeMirror never
      // leaves a stuck selection overlapping this widget.
      if (!view.state.selection.main.empty) {
        view.dispatch({ selection: { anchor: view.state.selection.main.head } });
      }
      if (event.target === frame || event.target === scroller) {
        if (view.state.readOnly) return;
        event.preventDefault();
        deactivateCell(activeCell);
        const span = widgetSpans.get(frame);
        view.dispatch({ selection: { anchor: span?.from ?? this.from }, scrollIntoView: true });
        view.focus();
        return;
      }
      pointerDown = {
        x: event.clientX,
        y: event.clientY,
        cell: closestCell(event.target, frame),
      };
    });

    frame.addEventListener('mouseup', (event) => {
      const start = pointerDown;
      pointerDown = null;
      if (!start?.cell) return;
      const moved = Math.hypot(event.clientX - start.x, event.clientY - start.y);
      const sel = window.getSelection();
      const hasRangeSelection = Boolean(sel && !sel.isCollapsed);
      // Only activate inline editing on a clean click inside one cell; if the
      // user dragged to select text across cells, leave native selection alone.
      if (moved >= 5 || hasRangeSelection) return;
      const cell = closestCell(event.target, frame);
      if (event.target instanceof Element && event.target.closest('a')) return;
      if (cell && cell === start.cell && activeCell !== cell) {
        activateCell(cell);
      }
    });

    frame.addEventListener('click', (event) => {
      const link = event.target instanceof Element ? event.target.closest('a') : null;
      if (!link) return;
      event.preventDefault();
      window.open(link.href, '_blank', 'noopener,noreferrer');
    });

    frame.addEventListener('focusout', (event) => {
      const next = event.relatedTarget;
      if (activeCell && (!next || !(next instanceof Node) || !activeCell.contains(next))) {
        deactivateCell(activeCell);
      }
    });

    frame.addEventListener('input', () => {
      this.writeBack(frame, view);
    });

    frame.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        window.getSelection()?.removeAllRanges();
        if (activeCell) {
          const cell = activeCell;
          deactivateCell(cell);
          cell.blur();
        }
        return;
      }
      if (!activeCell) return;
      if (event.key === 'Enter') {
        event.preventDefault();
        const cell = activeCell;
        deactivateCell(cell);
        cell.blur();
        return;
      }
      if (event.key === 'Tab') {
        event.preventDefault();
        const cells = allCells();
        const idx = cells.indexOf(activeCell);
        if (idx >= 0) {
          const nextIdx = event.shiftKey ? idx - 1 : idx + 1;
          if (nextIdx >= 0 && nextIdx < cells.length) {
            activateCell(cells[nextIdx], true);
          } else {
            const cell = activeCell;
            deactivateCell(cell);
            cell.blur();
          }
        }
      }
    });

    frame.addEventListener('paste', (event) => {
      if (!activeCell) return;
      event.preventDefault();
      const text = (event.clipboardData?.getData('text/plain') ?? '').replace(/\s+/g, ' ');
      const selection = window.getSelection();
      if (!selection || selection.rangeCount === 0 || text === '') return;
      const range = selection.getRangeAt(0);
      range.deleteContents();
      const inserted = document.createTextNode(text);
      range.insertNode(inserted);
      range.setStartAfter(inserted);
      range.collapse(true);
      selection.removeAllRanges();
      selection.addRange(range);
      this.writeBack(frame, view);
    });

    return frame;
  }
}
