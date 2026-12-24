// Live markdown for the prompt composer: the markdown parser drives decorations
// that style syntax as it is typed and fold the markers rendered markdown would
// not show, while bare URLs and link labels become clickable. The document stays
// plain markdown text, so what is sent is exactly what is typed.

import { foldService, LanguageSupport, syntaxTree } from '@codemirror/language';
import {
  deleteMarkupBackward as deleteMarkdownMarkupBackward,
  insertNewlineContinueMarkup as continueMarkdownMarkup,
  markdownLanguage,
  pasteURLAsLink,
} from '@codemirror/lang-markdown';
import { EditorView, keymap, ViewPlugin, type ViewUpdate } from '@codemirror/view';
import { history, historyKeymap, insertNewline } from '@codemirror/commands';
import {
  Prec,
  StateEffect,
  StateField,
  type EditorState,
  type Extension,
  type StateCommand,
} from '@codemirror/state';
import {
  buildMarkdownDecorations,
  caretOf,
  type MarkdownDecorations,
} from './liveMarkdownDecorations';
import { liveMarkdownTheme } from './liveMarkdownTheme';
import { setSkillLabels } from './inlineSkills';

// `##text` is not a heading in markdown — the space is required — so typing it
// used to leave the hashes sitting there as literal text while `## text` folded
// them away. Typing the first character of the title inserts that space, so a
// heading starts the moment it is recognisable and the document stays valid
// markdown. A single `#` is left alone: `#1` and `#release` are ordinary words.
function needsHeadingSpace(beforeCaret: string, typed: string): boolean {
  if (typed.length !== 1 || typed === ' ' || typed === '#') return false;
  // Up to three spaces of indentation still make a heading in CommonMark.
  return /^ {0,3}#{2,6}$/.test(beforeCaret);
}

function insideCode(view: EditorView, pos: number): boolean {
  let node: LinkNode | null = syntaxTree(view.state).resolveInner(pos, -1);
  while (node) {
    if (node.name === 'FencedCode' || node.name === 'CodeBlock' || node.name === 'InlineCode') {
      return true;
    }
    node = node.parent;
  }
  return false;
}

const headingAutoSpace = EditorView.inputHandler.of((view, from, to, text) => {
  if (from !== to) return false;
  const line = view.state.doc.lineAt(from);
  if (!needsHeadingSpace(line.text.slice(0, from - line.from), text)) return false;
  // Code is typed verbatim; `##x` inside a fence is the writer's own text.
  if (insideCode(view, from)) return false;
  view.dispatch({
    changes: { from, insert: ` ${text}` },
    selection: { anchor: from + 2 },
    scrollIntoView: true,
    userEvent: 'input.type',
  });
  return true;
});

// Decorations live in a state field rather than a view plugin because a table
// is drawn as a block widget, and CodeMirror only accepts block decorations
// from state. It rebuilds when the document, the caret, or the parse changes:
// the caret decides which markers fold, and the parser can finish a long paste
// after the transaction that inserted it, which would otherwise leave the tail
// of the draft unstyled until the next keystroke. A new set of skill names
// changes which inline code draws as a skill.
const markdownDecorations = StateField.define<MarkdownDecorations>({
  create: (state) => buildMarkdownDecorations(state),
  update(current, transaction) {
    const caretMoved = caretOf(transaction.startState) !== caretOf(transaction.state);
    const reparsed = syntaxTree(transaction.startState) !== syntaxTree(transaction.state);
    const skillsChanged = transaction.effects.some((effect) => effect.is(setSkillLabels));
    if (!transaction.docChanged && !caretMoved && !reparsed && !skillsChanged) return current;
    return buildMarkdownDecorations(transaction.state);
  },
  provide: (field) => [
    EditorView.decorations.from(field, (value) => value.all),
    // Only folded markers are atomic: arrow keys step over them instead of
    // through invisible characters, and Backspace at a boundary removes the
    // marker whole. Styling spans are deliberately excluded — making those
    // atomic would stop the caret entering a bold, code or link span at all.
    // The table widget is excluded too, so the caret can move in and edit it.
    EditorView.atomicRanges.of((view) => view.state.field(field).hidden),
  ],
});

// The structural slice of a lezer SyntaxNode that the tree walks here need.
interface LinkNode {
  name: string;
  from: number;
  to: number;
  parent: LinkNode | null;
  getChild(type: string): LinkNode | null;
}

// The href a click at `pos` would open: inside a bare URL, or inside the label
// of a [label](destination) link whose destination is a real URL.
export function linkHrefAt(state: EditorState, pos: number): string | null {
  let node: LinkNode | null = syntaxTree(state).resolveInner(pos, 1);
  while (node) {
    if (node.name === 'InlineCode' || node.name === 'FencedCode') return null;
    if (node.name === 'URL') return docHref(state, node.from, node.to);
    if (node.name === 'Link') {
      const url = node.getChild('URL');
      if (url) return docHref(state, url.from, url.to);
    }
    node = node.parent;
  }
  return null;
}

function docHref(state: EditorState, from: number, to: number): string | null {
  const text = state.doc.sliceString(from, to);
  if (/^www\./i.test(text)) return `https://${text}`;
  return /^https?:\/\//i.test(text) || /^mailto:/i.test(text) ? text : null;
}

// A click opens a link; a drag that selects across one does not. mousedown only
// remembers the candidate, and mouseup decides once the gesture is settled.
function linkInteraction() {
  let pending: { x: number; y: number; href: string } | null = null;
  return EditorView.domEventHandlers({
    mousedown(event, view) {
      pending = null;
      const plainClick =
        event.button === 0 &&
        event.detail === 1 &&
        !event.shiftKey &&
        !event.metaKey &&
        !event.ctrlKey;
      if (!plainClick) return;
      const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
      if (pos === null) return;
      const href = linkHrefAt(view.state, pos);
      if (href === null) return;
      pending = { x: event.clientX, y: event.clientY, href };
    },
    mouseup(event, view) {
      const candidate = pending;
      pending = null;
      if (!candidate) return;
      if (Math.hypot(event.clientX - candidate.x, event.clientY - candidate.y) > 4) return;
      if (!view.state.selection.main.empty) return;
      event.preventDefault();
      window.open(candidate.href, '_blank', 'noopener,noreferrer');
    },
  });
}

const nestedHTMLNodes = new Set(['HTMLBlock', 'HTMLTag', 'CommentBlock']);

function inNestedHTML(state: EditorState, pos: number, side: -1 | 1): boolean {
  return nestedHTMLNodes.has(syntaxTree(state).resolveInner(pos, side).name);
}

function markdownActiveAt(state: EditorState, pos: number, side: -1 | 1): boolean {
  return !inNestedHTML(state, pos, side) && markdownLanguage.isActiveAt(state, pos, side);
}

// The default markdown language used to nest an HTML parser in these nodes,
// which made markdown's editing commands inactive there. The narrow language
// keeps the same boundary so markdown keys do not continue or unwind a quote
// or list through raw HTML.
export const insertNewlineContinueMarkup: StateCommand = (target) => {
  const insideHTML = target.state.selection.ranges.some(
    (range) =>
      range.empty &&
      !markdownActiveAt(target.state, range.from, -1) &&
      !markdownActiveAt(target.state, range.from, 1),
  );
  if (insideHTML) return false;
  return continueMarkdownMarkup(target);
};

const deleteMarkupBackward: StateCommand = (target) => {
  const insideHTML = target.state.selection.ranges.some(
    (range) => range.empty && inNestedHTML(target.state, range.from, -1),
  );
  if (insideHTML) return false;
  return deleteMarkdownMarkupBackward(target);
};

// `insertNewlineContinueMarkup` only acts inside list and quote markup — on a
// heading or an ordinary line it declines — so an unconditional newline has to
// back it up, or the key does nothing at all.
function breakLine(view: EditorView): boolean {
  return insertNewlineContinueMarkup(view) || insertNewline(view);
}

// CodeMirror measures again when the field's height or its top and bottom
// padding change, but not its sides. The composer moves the draft between its
// + and send through that side padding (the first send closes the field up),
// so without a redraw the caret stays where the draft used to start.
export interface ComposerInsetTargets {
  leadPx: number;
  trailPx: number;
  indentPx: number;
}

export const composerInsetTargetsChanged = StateEffect.define<ComposerInsetTargets>();

// The field's 240ms padding ease, plus enough slack for the frame that lands
// after it. The exact inputs arrive from React, so no frame ever has to read
// computed style while layout is dirty.
const INSET_INVALIDATION_MS = 320;

function sameInsetTargets(left: ComposerInsetTargets, right: ComposerInsetTargets): boolean {
  return (
    left.leadPx === right.leadPx &&
    left.trailPx === right.trailPx &&
    left.indentPx === right.indentPx
  );
}

interface ComposerInsetClock {
  now(): number;
  requestFrame(callback: () => void): number;
  cancelFrame(handle: number): void;
  setTimeout(callback: () => void, delayMs: number): number;
  clearTimeout(handle: number): void;
}

export class ComposerInsetRedraws {
  private active = false;
  private frame: number | null = null;
  private timer: number | null = null;
  private until = 0;

  constructor(
    private readonly clock: ComposerInsetClock,
    private readonly redraw: () => void,
  ) {}

  start(): void {
    this.active = true;
    this.until = this.clock.now() + INSET_INVALIDATION_MS;
    if (this.timer !== null) this.clock.clearTimeout(this.timer);
    this.timer = this.clock.setTimeout(() => {
      this.finish();
    }, INSET_INVALIDATION_MS);
    this.scheduleFrame();
  }

  private finish(): void {
    if (!this.active) return;
    this.active = false;
    this.until = 0;
    this.cancelScheduled();
    this.redraw();
  }

  destroy(): void {
    this.active = false;
    this.until = 0;
    this.cancelScheduled();
  }

  private scheduleFrame(): void {
    if (!this.active || this.frame !== null) return;
    this.frame = this.clock.requestFrame(() => {
      this.frame = null;
      if (!this.active || this.clock.now() >= this.until) return;
      this.redraw();
      this.scheduleFrame();
    });
  }

  private cancelScheduled(): void {
    if (this.frame !== null) this.clock.cancelFrame(this.frame);
    if (this.timer !== null) this.clock.clearTimeout(this.timer);
    this.frame = null;
    this.timer = null;
  }
}

function insetTransition(event: TransitionEvent): boolean {
  return event.propertyName === 'padding-left' || event.propertyName === 'padding-right';
}

export function caretFollowsInsets(initialTargets: ComposerInsetTargets): Extension {
  return ViewPlugin.fromClass(
    class {
      private targets = initialTargets;
      private readonly redraws: ComposerInsetRedraws;
      private readonly contentDOM: HTMLElement;
      private readonly onTransitionRun: (event: TransitionEvent) => void;

      constructor(view: EditorView) {
        this.contentDOM = view.contentDOM;
        this.redraws = new ComposerInsetRedraws(
          {
            now: () => window.performance.now(),
            requestFrame: (callback) => window.requestAnimationFrame(callback),
            cancelFrame: (handle) => {
              window.cancelAnimationFrame(handle);
            },
            setTimeout: (callback, delayMs) => window.setTimeout(callback, delayMs),
            clearTimeout: (handle) => {
              window.clearTimeout(handle);
            },
          },
          () => {
            view.dispatch({ selection: view.state.selection });
          },
        );
        this.onTransitionRun = (event) => {
          if (insetTransition(event)) this.redraws.start();
        };
        view.contentDOM.addEventListener('transitionrun', this.onTransitionRun);
      }

      update(update: ViewUpdate) {
        let next: ComposerInsetTargets | null = null;
        for (const transaction of update.transactions) {
          for (const effect of transaction.effects) {
            if (effect.is(composerInsetTargetsChanged)) next = effect.value;
          }
        }
        if (!next || sameInsetTargets(this.targets, next)) return;
        this.targets = next;
        this.redraws.start();
      }

      destroy() {
        this.redraws.destroy();
        this.contentDOM.removeEventListener('transitionrun', this.onTransitionRun);
      }
    },
  );
}

function headingLevel(typeName: string): number | null {
  const match = /^(?:ATX|Setext)Heading(\d)$/.exec(typeName);
  return match ? Number(match[1]) : null;
}

type EditorSyntaxNode = ReturnType<typeof syntaxTree>['topNode'];

// The heading folding service from CodeMirror's markdown support, kept without
// that package's nested HTML language and completion support.
const headerIndent = foldService.of((state, start, end) => {
  let node: EditorSyntaxNode | null = syntaxTree(state).resolveInner(end, -1);
  while (node) {
    if (node.from < start) break;
    const level = headingLevel(node.type.name);
    if (level !== null) {
      let last = node;
      for (;;) {
        const next = last.nextSibling;
        const nextLevel = next ? headingLevel(next.type.name) : null;
        if (!next || (nextLevel !== null && nextLevel <= level)) break;
        last = next;
      }
      if (last.to > end) return { from: end, to: last.to };
    }
    node = node.parent;
  }
  return null;
});

// `markdownLanguage` already carries the CommonMark, GFM, subscript,
// superscript, and emoji parsing this composer uses. Installing it directly
// keeps markdown's editing commands and paste behavior without the default
// markdown support's nested HTML parser, CSS/JavaScript language chain, or
// unused HTML completions.
const narrowMarkdown = new LanguageSupport(markdownLanguage, [
  headerIndent,
  pasteURLAsLink,
  Prec.high(
    keymap.of([
      { key: 'Enter', run: insertNewlineContinueMarkup },
      { key: 'Backspace', run: deleteMarkupBackward },
    ]),
  ),
]);

// One editor package for live markdown: GFM parsing, live decorations, link
// clicks, undo, and the newline bindings. The theme is the caller's — the
// composer's field by default, the note editor's own in the document. Plain
// Enter never reaches the composer — it intercepts Enter to send — so
// Shift+Enter and Alt+Enter are the ways to break a line there, both
// continuing the list or quote the caret sits in. Backspace unwinds that
// markup, which is how a folded `### ` marker is removed.
export function liveMarkdown(theme: Extension = liveMarkdownTheme) {
  return [
    narrowMarkdown,
    headingAutoSpace,
    markdownDecorations,
    linkInteraction(),
    theme,
    // Native browser selection and caret (styled via ::selection and caret-color)
    // highlight only text glyphs, never empty line endings, composer padding, or
    // table widgets.
    history(),
    keymap.of([
      ...historyKeymap,
      { key: 'Shift-Enter', run: breakLine },
      { key: 'Alt-Enter', run: breakLine },
    ]),
  ];
}
