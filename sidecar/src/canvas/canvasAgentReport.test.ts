import assert from 'node:assert/strict';
import { test } from 'node:test';
import { agentFrame, buildReport } from './canvasAgentReport.js';
import { AUTO_DESIGN_SYSTEM_REF } from './designSystems.js';
import type { CanvasDiagnostic, CanvasFrame, PreviewLayout } from '@droidex/protocol';

function frame(diagnostics: CanvasDiagnostic[]): CanvasFrame {
  return {
    designId: 'design-1',
    name: 'Settings',
    rect: { x: 0, y: 0, width: 720, height: 720 },
    layoutVersion: 1,
    manifestVersion: 1,
    revisionId: 'revision-1',
    designSystem: AUTO_DESIGN_SYSTEM_REF,
    variantOf: null,
    seededRevisionId: null,
    hidden: false,
    build: {
      status: 'ready',
      revisionId: 'revision-1',
      artifactId: 'artifact-1',
      elements: [],
      outline: { nodes: [], truncated: false },
      diagnostics,
      generation: 1,
    },
  };
}

test('a ready build separates bundle warnings, kit findings and code-quality notes', () => {
  const report = buildReport(
    frame([
      { code: 'css_warning', message: 'A bundle warning.' },
      { code: 'design_system_color', message: 'A kit finding.', file: 'main.tsx', line: 4 },
      { code: 'code_quality_unused', message: 'A code-quality note.', file: 'main.tsx', line: 2 },
    ]),
    null,
  );
  assert.equal(report.status, 'ready');
  if (report.status !== 'ready') return;
  assert.deepEqual(
    report.warnings?.map(({ code }) => code),
    ['css_warning'],
  );
  assert.deepEqual(
    report.designSystem?.diagnostics.map(({ code }) => code),
    ['design_system_color'],
  );
  assert.deepEqual(
    report.codeQuality?.diagnostics.map(({ code }) => code),
    ['code_quality_unused'],
  );
  assert.match(report.codeQuality?.next ?? '', /Code quality, not a build error/);
});

test('a build without notes has no code-quality section', () => {
  const report = buildReport(frame([]), null);
  assert.equal(report.status, 'ready');
  if (report.status !== 'ready') return;
  assert.equal(report.codeQuality, undefined);
  assert.equal(report.warnings, undefined);
  assert.equal(report.designSystem, undefined);
});

test('a kit finding names the rule in effect: Guide notes it on the built frame, Strict fails the build', () => {
  const finding = {
    code: 'design_system_color',
    message: 'A raw colour.',
    file: 'main.tsx',
    line: 4,
  };
  const guide = buildReport(frame([finding]), null);
  assert.equal(guide.status, 'ready');
  if (guide.status !== 'ready') return;
  assert.match(
    guide.designSystem?.next ?? '',
    /^Guide design-system rule: [^.]*user sees these as notes/,
  );

  const strict = buildReport(
    {
      ...frame([]),
      build: {
        status: 'failed',
        revisionId: 'revision-1',
        diagnostics: [finding],
        lastWorkingRevisionId: null,
        generation: 1,
      },
    },
    null,
  );
  assert.equal(strict.status, 'failed');
  assert.match(strict.next, /^Strict design-system rule: the frame did not build/);
  assert.match(
    strict.next,
    /Fix main\.tsx line 4 and write again with expectedRevisionId "revision-1"\.$/,
  );

  const broken = buildReport(
    {
      ...frame([]),
      build: {
        status: 'failed',
        revisionId: 'revision-1',
        diagnostics: [
          { code: 'syntax_error', message: 'Unexpected token', file: 'main.tsx', line: 3 },
        ],
        lastWorkingRevisionId: null,
        generation: 1,
      },
    },
    null,
  );
  assert.equal(
    broken.next,
    'Fix main.tsx line 3 and write again with expectedRevisionId "revision-1".',
  );
});

test('an agent sees a frame the user hid marked hidden, and a shown one unmarked', () => {
  assert.equal(agentFrame({ ...frame([]), hidden: true }, null).hidden, true);
  assert.equal('hidden' in agentFrame(frame([]), null), false);
});

test('a rendered build reports its layout, with a note for each thing that does not fit the frame', () => {
  const rendered = (layout: PreviewLayout) =>
    buildReport(frame([]), {
      designId: 'design-1',
      revisionId: 'revision-1',
      outcome: 'rendered',
      errors: [],
      layout,
    });
  const fits = rendered({
    viewportWidth: 1440,
    viewportHeight: 900,
    contentLeft: 0,
    contentWidth: 1440,
    contentHeight: 1600,
    overflowX: 0,
    overflowY: 700,
    clippedBottom: 0,
    clippedText: 0,
  });
  assert.equal(fits.status, 'ready');
  assert.ok(fits.status === 'ready' && fits.layout);
  assert.deepEqual(fits.layout.scrolls, { x: 0, y: 700 });
  assert.equal(fits.layout.notes, undefined);
  assert.match(fits.next, /^Built and rendered\. To change it/);

  const pinned = rendered({
    viewportWidth: 1800,
    viewportHeight: 900,
    contentLeft: 0,
    contentWidth: 1440,
    contentHeight: 400,
    overflowX: 0,
    overflowY: 0,
    clippedBottom: 0,
    clippedText: 2,
  });
  assert.ok(pinned.status === 'ready' && pinned.layout?.notes);
  assert.equal(pinned.layout.notes.length, 3);
  assert.match(pinned.layout.notes[0], /1440px of the 1800px frame, leaving 360px empty/);
  assert.match(pinned.layout.notes[1], /ends 500px above/);
  assert.match(pinned.layout.notes[2], /^2 text boxes cut off/);
  assert.match(pinned.next, /layout may not fit the frame/);

  // A centred column leaves its margins on both sides on purpose.
  const centred = rendered({
    viewportWidth: 1800,
    viewportHeight: 900,
    contentLeft: 300,
    contentWidth: 1500,
    contentHeight: 900,
    overflowX: 0,
    overflowY: 0,
    clippedBottom: 0,
    clippedText: 0,
  });
  assert.ok(centred.status === 'ready' && centred.layout);
  assert.equal(centred.layout.notes, undefined);

  const wide = rendered({
    viewportWidth: 393,
    viewportHeight: 852,
    contentLeft: 0,
    contentWidth: 520,
    contentHeight: 852,
    overflowX: 127,
    overflowY: 0,
    clippedBottom: 0,
    clippedText: 0,
  });
  assert.ok(wide.status === 'ready' && wide.layout?.notes);
  assert.deepEqual(wide.layout.notes.length, 1);
  assert.match(wide.layout.notes[0], /127px wider than the frame/);

  // An h-screen overflow-hidden root cuts off what does not fit a short frame.
  const short = rendered({
    viewportWidth: 1110,
    viewportHeight: 640,
    contentLeft: 0,
    contentWidth: 1110,
    contentHeight: 864,
    overflowX: 0,
    overflowY: 0,
    clippedBottom: 224,
    clippedText: 0,
  });
  assert.ok(short.status === 'ready' && short.layout?.notes);
  assert.deepEqual(short.layout.notes.length, 1);
  assert.match(short.layout.notes[0], /cut off 224px below the frame's bottom edge/);
});
