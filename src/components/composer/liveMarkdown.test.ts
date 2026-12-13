import assert from 'node:assert/strict';
import test from 'node:test';

import { pasteURLAsLink } from '@codemirror/lang-markdown';
import { foldable } from '@codemirror/language';
import {
  EditorState,
  type StateCommand,
  type Transaction,
  type TransactionSpec,
} from '@codemirror/state';
import { keymap } from '@codemirror/view';
import { buildMarkdownDecorations } from './liveMarkdownDecorations';
import { parseTableRows } from './liveMarkdownTable';
import {
  ComposerInsetRedraws,
  insertNewlineContinueMarkup,
  linkHrefAt,
  liveMarkdown,
} from './liveMarkdown';

function editorState(doc: string, caret = doc.length): EditorState {
  return EditorState.create({
    doc,
    selection: { anchor: caret },
    extensions: liveMarkdown(),
  });
}

function scanDecorations(state: EditorState) {
  const decorations = buildMarkdownDecorations(state);
  const classes = new Set<string>();
  const styled = new Map<string, string[]>();
  const blockReplacements: string[] = [];
  decorations.all.between(0, state.doc.length, (from, to, value) => {
    const className = typeof value.spec.class === 'string' ? value.spec.class : null;
    if (className !== null) {
      classes.add(className);
      const texts = styled.get(className) ?? [];
      texts.push(state.doc.sliceString(from, to));
      styled.set(className, texts);
    }
    if (value.spec.block === true) blockReplacements.push(state.doc.sliceString(from, to));
  });
  const hiddenRanges: Array<{ from: number; to: number; text: string }> = [];
  decorations.hidden.between(0, state.doc.length, (from, to) => {
    hiddenRanges.push({ from, to, text: state.doc.sliceString(from, to) });
  });
  hiddenRanges.sort((left, right) => left.from - right.from || left.to - right.to);
  return {
    classes,
    blockReplacements,
    hiddenTexts: hiddenRanges.map((range) => range.text),
    styledTexts(className: string) {
      return styled.get(className) ?? [];
    },
  };
}

function runMarkdownCommand(doc: string, caret: number, command: StateCommand) {
  let state = editorState(doc, caret);
  const target = {
    get state() {
      return state;
    },
    dispatch(transaction: Transaction) {
      state = transaction.state;
    },
  };
  return {
    handled: command(target),
    doc: state.doc.toString(),
    caret: state.selection.main.head,
  };
}

function markdownKeyCommand(key: string): StateCommand {
  for (const binding of editorState('').facet(keymap).flat()) {
    if (binding.key !== key || !binding.run) continue;
    const run = binding.run;
    return (target) => Reflect.apply(run, undefined, [target]) === true;
  }
  throw new Error(`Missing markdown key binding: ${key}`);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function invokePasteHandler(extension: unknown, event: unknown, target: unknown): boolean {
  if (!isRecord(extension) || !isRecord(extension.domEventHandlers)) {
    throw new Error('Expected a CodeMirror extension with DOM event handlers');
  }
  const handler = extension.domEventHandlers.paste;
  if (typeof handler !== 'function') throw new Error('Expected a paste event handler');
  return handler(event, target) === true;
}

function runUrlPaste(doc: string, from: number, to: number, pasted: string) {
  let state = EditorState.create({
    doc,
    selection: { anchor: from, head: to },
    extensions: liveMarkdown(),
  });
  const target = {
    get state() {
      return state;
    },
    dispatch(spec: TransactionSpec) {
      state = state.update(spec).state;
    },
  };
  const event = {
    clipboardData: {
      getData: (type: string) => (type === 'text/plain' ? pasted : ''),
    },
  };
  return {
    handled: invokePasteHandler(pasteURLAsLink, event, target),
    doc: state.doc.toString(),
  };
}

test('live markdown styles and folds heading, emphasis, and inline code markers', () => {
  const state = editorState('## Plan\n\nship **now** and _softly_ with `code`');
  const scan = scanDecorations(state);

  assert.equal(scan.classes.has('cm-md-h2'), true);
  assert.deepEqual(scan.styledTexts('cm-md-strong'), ['**now**']);
  assert.deepEqual(scan.styledTexts('cm-md-em'), ['_softly_']);
  assert.deepEqual(scan.styledTexts('inline-code'), ['`code`']);
  assert.deepEqual(scan.hiddenTexts, ['## ', '**', '**', '_', '_', '`', '`']);
});

test('live markdown decorates GFM strikethrough and task markers', () => {
  const state = editorState('~~gone~~\n\n- [x] done\n- [ ] open');
  const scan = scanDecorations(state);

  assert.deepEqual(scan.styledTexts('cm-md-strike'), ['~~gone~~']);
  assert.deepEqual(scan.styledTexts('cm-md-task-done'), ['[x]']);
  assert.deepEqual(scan.styledTexts('cm-md-task'), ['[ ]']);
  assert.deepEqual(scan.hiddenTexts, ['~~', '~~']);
});

test('live markdown draws a GFM table away from the caret and source at it', () => {
  const source = '| head | done |\n| ---- | ---- |\n| a | b |';
  const away = scanDecorations(editorState(`${source}\n\nafter`));
  assert.deepEqual(away.blockReplacements, [source]);
  assert.deepEqual(parseTableRows(source), {
    header: ['head', 'done'],
    delimiter: '| ---- | ---- |',
    body: [['a', 'b']],
  });

  const editing = scanDecorations(editorState(source, 5));
  assert.deepEqual(editing.blockReplacements, []);
  assert.equal(editing.classes.has('cm-md-table'), true);
  assert.deepEqual(editing.styledTexts('cm-md-tablehead'), ['| head | done |']);
});

test('live markdown styles link text and resolves clickable link hrefs', () => {
  const doc = '[label](https://example.com) and https://example.com';
  const state = editorState(doc);
  const scan = scanDecorations(state);

  assert.deepEqual(scan.hiddenTexts, ['[', '](https://example.com)']);
  assert.deepEqual(scan.styledTexts('cm-md-url cm-md-url-site'), ['https://example.com']);
  assert.equal(linkHrefAt(state, doc.indexOf('label') + 2), 'https://example.com');
  assert.equal(linkHrefAt(state, doc.lastIndexOf('https://') + 4), 'https://example.com');
  assert.equal(linkHrefAt(state, doc.indexOf('and') + 1), null);
});

test('raw HTML stays undecorated markdown text', () => {
  const state = editorState('<div class="x">\nhello **not markdown**\n</div>');
  const scan = scanDecorations(state);

  assert.deepEqual([...scan.classes], []);
  assert.deepEqual(scan.hiddenTexts, []);
  assert.deepEqual(scan.blockReplacements, []);
});

test('pasting a URL links a plain selection but leaves code and HTML text alone', () => {
  assert.deepEqual(runUrlPaste('hello', 0, 5, 'https://example.com'), {
    handled: true,
    doc: '[hello](https://example.com)',
  });
  assert.deepEqual(runUrlPaste('`hello`', 1, 6, 'https://example.com'), {
    handled: false,
    doc: '`hello`',
  });
  assert.deepEqual(runUrlPaste('<div>\nhello world\n</div>', 7, 12, 'https://example.com'), {
    handled: false,
    doc: '<div>\nhello world\n</div>',
  });
});

test('markdown folding covers heading sections and GFM tables', () => {
  const headings = editorState('## Plan\n\nbody\nmore\n\n## Next\n\nend');
  const firstHeading = headings.doc.line(1);
  assert.deepEqual(foldable(headings, firstHeading.from, firstHeading.to), { from: 7, to: 18 });

  const table = editorState('| a |\n| - |\n| b |\n\nafter');
  const tableStart = table.doc.line(1);
  assert.deepEqual(foldable(table, tableStart.from, tableStart.to), { from: 5, to: 17 });
});

test('Enter continuation continues bullet and ordered lists', () => {
  const bindings = editorState('- one')
    .facet(keymap)
    .flatMap((bindingsInPrecedence) => bindingsInPrecedence.map((binding) => binding.key));
  assert.equal(bindings.includes('Enter'), true);
  assert.equal(bindings.includes('Shift-Enter'), true);
  assert.equal(bindings.includes('Backspace'), true);

  assert.deepEqual(runMarkdownCommand('- one', '- one'.length, insertNewlineContinueMarkup), {
    handled: true,
    doc: '- one\n- ',
    caret: 8,
  });
  assert.deepEqual(runMarkdownCommand('1. one', '1. one'.length, insertNewlineContinueMarkup), {
    handled: true,
    doc: '1. one\n2. ',
    caret: 10,
  });
});

test('Enter continuation respects the raw HTML boundary in quoted markup', () => {
  const quotedHTML = '> <div>\n> hello\n> more';
  assert.deepEqual(runMarkdownCommand(quotedHTML, 10, insertNewlineContinueMarkup), {
    handled: false,
    doc: quotedHTML,
    caret: 10,
  });
  assert.deepEqual(runMarkdownCommand(quotedHTML, 9, insertNewlineContinueMarkup), {
    handled: true,
    doc: '> <div>\n>\n>  hello\n> more',
    caret: 12,
  });

  const listedHTML = '- <div>\n  hello\n  more';
  assert.deepEqual(runMarkdownCommand(listedHTML, 11, insertNewlineContinueMarkup), {
    handled: false,
    doc: listedHTML,
    caret: 11,
  });
});

test('Backspace unwinds list and quote markup at its boundary', () => {
  const backspace = markdownKeyCommand('Backspace');
  assert.deepEqual(runMarkdownCommand('- item', 2, backspace), {
    handled: true,
    doc: 'item',
    caret: 0,
  });
  assert.deepEqual(runMarkdownCommand('> item', 2, backspace), {
    handled: true,
    doc: 'item',
    caret: 0,
  });
});

test('Backspace leaves quoted and listed raw HTML untouched', () => {
  const backspace = markdownKeyCommand('Backspace');
  const quotedHTML = '> <div>\n> continuation';
  assert.deepEqual(runMarkdownCommand(quotedHTML, 10, backspace), {
    handled: false,
    doc: quotedHTML,
    caret: 10,
  });

  const listedHTML = '- <div>\n  continuation';
  assert.deepEqual(runMarkdownCommand(listedHTML, 10, backspace), {
    handled: false,
    doc: listedHTML,
    caret: 10,
  });
});

function redrawHarness() {
  let now = 0;
  let nextHandle = 1;
  const frames = new Map<number, () => void>();
  const timers = new Map<number, { callback: () => void; due: number }>();
  const delays: number[] = [];
  const redraws: number[] = [];
  const controller = new ComposerInsetRedraws(
    {
      now: () => now,
      requestFrame: (callback) => {
        const handle = nextHandle++;
        frames.set(handle, callback);
        return handle;
      },
      cancelFrame: (handle) => {
        frames.delete(handle);
      },
      setTimeout: (callback, delayMs) => {
        delays.push(delayMs);
        const handle = nextHandle++;
        timers.set(handle, { callback, due: now + delayMs });
        return handle;
      },
      clearTimeout: (handle) => {
        timers.delete(handle);
      },
    },
    () => {
      redraws.push(now);
    },
  );
  return {
    controller,
    redraws,
    delays,
    counts: () => ({ frames: frames.size, timers: timers.size }),
    fireFrame(elapsedMs: number) {
      now += elapsedMs;
      const first = frames.entries().next();
      assert.equal(first.done, false, 'expected a scheduled animation frame');
      const [handle, callback] = first.value;
      frames.delete(handle);
      callback();
    },
    fireTimer() {
      const first = timers.entries().next();
      assert.equal(first.done, false, 'expected a scheduled fallback timer');
      const [handle, timer] = first.value;
      timers.delete(handle);
      now = timer.due;
      timer.callback();
    },
  };
}

test('composer insets redraw every frame and once more at the bounded completion', () => {
  const harness = redrawHarness();
  harness.controller.start();
  assert.deepEqual(harness.counts(), { frames: 1, timers: 1 });
  assert.deepEqual(harness.delays, [320]);

  harness.fireFrame(16);
  harness.fireFrame(16);
  assert.deepEqual(harness.redraws, [16, 32]);
  assert.deepEqual(harness.counts(), { frames: 1, timers: 1 });

  harness.fireTimer();
  assert.deepEqual(harness.redraws, [16, 32, 320]);
  assert.deepEqual(harness.counts(), { frames: 0, timers: 0 });
});

test('a rapid inset retarget extends redraws through the full second window', () => {
  const harness = redrawHarness();
  harness.controller.start();
  harness.fireFrame(16);
  harness.fireFrame(34);
  harness.controller.start();
  assert.deepEqual(harness.counts(), { frames: 1, timers: 1 });
  assert.deepEqual(harness.delays, [320, 320]);

  harness.fireFrame(100);
  harness.fireFrame(100);
  harness.fireFrame(100);
  assert.deepEqual(harness.redraws, [16, 50, 150, 250, 350]);

  harness.fireTimer();
  assert.deepEqual(harness.redraws, [16, 50, 150, 250, 350, 370]);
  assert.deepEqual(harness.counts(), { frames: 0, timers: 0 });
});

test('destroy cancels frame and fallback work without a final redraw', () => {
  const harness = redrawHarness();
  harness.controller.start();
  harness.controller.destroy();
  assert.deepEqual(harness.redraws, []);
  assert.deepEqual(harness.counts(), { frames: 0, timers: 0 });
});
