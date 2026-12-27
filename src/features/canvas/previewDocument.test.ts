import assert from 'node:assert/strict';
import test from 'node:test';
import {
  MAX_PREVIEW_SNAPSHOT_EVENTS,
  previewSelectScript,
  readPreviewSnapshot,
  type PreviewInstance,
} from './previewDocument';

const instance: PreviewInstance = {
  nonce: 'a'.repeat(32),
  designId: 'dsg_hey',
  revisionId: 'rev_02',
  generation: 4,
};

function answer(overrides: Record<string, unknown>): string {
  return JSON.stringify({ ...instance, events: [], dropped: 0, ...overrides });
}

const selected = {
  elementId: 'el_1',
  instancePath: '0/2',
  rect: { x: -4, y: 2.5, width: 120, height: 0 },
  styles: { gap: '4px', color: 'rgb(0, 0, 0)' },
  text: 'Welcome',
  parentDisplay: 'flex',
};

test('a snapshot from another instance is refused', () => {
  for (const drift of [
    { nonce: 'b'.repeat(32) },
    { designId: 'dsg_other' },
    { revisionId: 'rev_03' },
    { generation: 5 },
  ]) {
    assert.equal(readPreviewSnapshot(answer(drift), instance), null, JSON.stringify(drift));
  }
});

test('a malformed or oversized answer is refused whole', () => {
  for (const value of [
    null,
    42,
    'not json',
    '[]',
    answer({ events: {} }),
    answer({ dropped: -1 }),
    answer({ events: [{ event: 'unknown' }] }),
    answer({ events: [{ event: 'resize', width: -1, height: 10 }] }),
    answer({ events: [{ event: 'resize', width: 1.5, height: 10 }] }),
    answer({ events: [{ event: 'layout', viewportWidth: 1440, viewportHeight: 900 }] }),
    answer({ events: [{ event: 'selection', element: selected }] }),
    answer({ events: [{ event: 'selection', sequence: 0, element: null }] }),
    answer({ events: [{ event: 'selection', sequence: 1.5, element: null }] }),
    answer({
      events: [{ event: 'selection', sequence: 1, element: { ...selected, elementId: '' } }],
    }),
    answer({ events: [{ event: 'selection', sequence: 1, elementId: 'el_1', instancePath: '0' }] }),
    answer({
      events: [
        {
          event: 'selection',
          sequence: 1,
          element: { ...selected, rect: { ...selected.rect, width: -1 } },
        },
      ],
    }),
    answer({
      events: [{ event: 'selection', sequence: 1, element: { ...selected, styles: { gap: 4 } } }],
    }),
    answer({
      events: [{ event: 'selection', sequence: 1, element: { ...selected, parentDisplay: null } }],
    }),
    answer({ events: [{ event: 'diagnostics', diagnostics: [{ code: 'x' }] }] }),
    // One event over the queue cap is refused, not trimmed.
    answer({
      events: Array.from({ length: MAX_PREVIEW_SNAPSHOT_EVENTS + 1 }, () => ({ event: 'ready' })),
    }),
    // One good event does not carry a bad one past the boundary.
    answer({ events: [{ event: 'ready' }, { event: 'resize', width: 'wide', height: 1 }] }),
    // Past the snapshot's byte bound, in characters four bytes each.
    answer({ events: [{ event: 'ready' }] }).replace(
      '"events"',
      `"padding":"${'😀'.repeat(90_000)}","events"`,
    ),
  ]) {
    assert.equal(readPreviewSnapshot(value, instance), null, String(value).slice(0, 80));
  }
});

test('an element’s text past the cap is not offered, rather than cut', () => {
  // An element's text is not cut: the board may write it back whole, so past the
  // cap it is not offered at all rather than cut.
  const long = readPreviewSnapshot(
    answer({
      events: [
        { event: 'selection', sequence: 1, element: { ...selected, text: '界'.repeat(200) } },
      ],
    }),
    instance,
  )?.events[0];
  assert.ok(long?.event === 'selection');
  assert.equal(long.element?.text, null);
});

test('a selection command is a fixed call whose previewed styles are data, not code', () => {
  const script = previewSelectScript(
    { elementId: 'el_1', instancePath: '0/2', styles: { color: '</script><b>' }, text: '<b>' },
    ['color'],
    7,
  );
  const call = 'globalThis.__droidexCanvasPreview.select(';

  assert.ok(script.startsWith(call) && script.endsWith(')'));
  assert.equal(script.includes('<'), false);
  assert.deepEqual(JSON.parse(script.slice(call.length, -1)), {
    target: {
      elementId: 'el_1',
      instancePath: '0/2',
      styles: { color: '</script><b>' },
      text: '<b>',
    },
    properties: ['color'],
    sequence: 7,
  });
});
