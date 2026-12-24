// What only the board facade can wire: truthful frame state, preview cleanup,
// chat tagging scope, and kit diagnostics. Geometry, keyboard roving, pointer
// ownership and annotations are owned by the real-browser board smoke.

import assert from 'node:assert/strict';
import test from 'node:test';
import { PresenceContext } from 'framer-motion';
import { createElement, useState } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { CanvasBoard, type CanvasBoardProps } from './CanvasBoard';
import { NO_PRESENCE, type CanvasPresence } from './canvasPresence';
import { DesignPreview } from './DesignPreview';
import type { FrameActions } from './FrameToolbar';
import { PreviewRuns } from './previewRuns';
import { useElementEditor } from './useElementEditor';
import { SELECT_MODE, type BoardInteraction } from './canvasState';
import type { CanvasFrame, CanvasSnapshot, FrameRect } from '@droidex/protocol';

const ACKNOWLEDGED: FrameRect = { x: 100, y: 50, width: 400, height: 300 };

const FRAME_ACTIONS: FrameActions = {
  history: { listRevisions: () => Promise.resolve([]), switchRevision: () => Promise.resolve() },
  canEdit: false,
  rename: () => Promise.resolve(),
  picksIn: () => [],
  makeVariants: () => Promise.resolve(),
  variantWork: { subscribe: () => () => undefined, of: () => null },
  sourceOf: () => null,
  applyVariant: () => Promise.resolve(false),
  saveToLibrary: () => undefined,
  exportImage: () => undefined,
  exportToProject: null,
};

function frame(designId: string, rect: FrameRect): CanvasFrame {
  return {
    designId,
    name: `Design ${designId}`,
    rect,
    layoutVersion: 3,
    manifestVersion: 1,
    revisionId: 'rev_01',
    designSystem: { id: 'droidex', version: 1, mode: 'dark' },
    variantOf: null,
    seededRevisionId: null,
    hidden: false,
    build: { status: 'pending', generation: 1 },
  };
}

function withBuild(base: CanvasFrame, build: CanvasFrame['build']): CanvasFrame {
  return { ...base, build };
}

function snapshotOf(...frames: CanvasFrame[]): CanvasSnapshot {
  return { canvasId: 'cv_01', sequence: 7, frames, annotationsVersion: 0, annotations: [] };
}

/** The board as its mount runs it, with the element editor the mount keeps beside it. */
function EditableBoard(props: Omit<CanvasBoardProps, 'runs' | 'editor'>) {
  const [runs] = useState(() => new PreviewRuns());
  const editor = useElementEditor({
    canvasId: props.snapshot.canvasId,
    frames: props.snapshot.frames,
    runs,
    active: props.interaction.mode === 'edit',
    hovering: false,
    onEditElement: () => Promise.reject(new Error('This board makes no edits.')),
  });
  return createElement(CanvasBoard, { ...props, runs, editor });
}

function board(
  snapshot: CanvasSnapshot,
  interaction: BoardInteraction = SELECT_MODE,
  presence: CanvasPresence = NO_PRESENCE,
  pins: Pick<Parameters<typeof CanvasBoard>[0], 'pinnedIds' | 'onTagFrames'> = {},
) {
  return createElement(EditableBoard, {
    ...pins,
    snapshot,
    interaction,
    presence,
    frameActions: FRAME_ACTIONS,
    onInteractionChange: () => undefined,
    onArrangeFrames: () => Promise.resolve(),
    onAnnotate: () => Promise.resolve(),
    renderPreview: (frame, revisionId) =>
      createElement(DesignPreview, {
        canvasId: snapshot.canvasId,
        frame,
        revisionId,
        readArtifact: () => Promise.resolve(null),
        reportPreview: () => undefined,
      }),
  });
}

function render(...args: Parameters<typeof board>): string {
  return renderToStaticMarkup(board(...args));
}

test('the board opens at 100% with Fit live only when there is something to fit', () => {
  const empty = render(snapshotOf());
  const filled = render(snapshotOf(frame('dsg_hey', ACKNOWLEDGED)));

  assert.match(empty, /100%/);
  assert.match(empty, /aria-label="Fit"[^>]*disabled=""/);
  assert.match(filled, /aria-label="Fit"/);
  assert.equal(/aria-label="Fit"[^>]*disabled/.test(filled), false);
});

test('a frame with no live preview says only what is true of it', () => {
  const base = frame('dsg_hey', ACKNOWLEDGED);
  const reserved = { ...base, revisionId: null };
  const empty = render(snapshotOf(reserved));
  const kairo = { key: 'ses_1', name: 'Kairo', color: 'crimson' } as const;
  const writing = render(
    snapshotOf(reserved),
    SELECT_MODE,
    new Map([['dsg_hey', { agent: kairo, named: false }]]),
  );
  const building = render(snapshotOf(withBuild(base, { status: 'building', generation: 2 })));
  const cancelled = render(snapshotOf(withBuild(base, { status: 'cancelled', generation: 2 })));
  const failed = render(
    snapshotOf(
      withBuild(base, {
        status: 'failed',
        generation: 2,
        lastWorkingRevisionId: null,
        diagnostics: [
          { code: 'syntax_error', message: 'Unexpected token', file: 'main.tsx', line: 3 },
        ],
      }),
    ),
  );

  // A reserved frame shimmers as written only while an agent works on it, and
  // takes that agent's colour.
  assert.match(empty, /Empty frame/);
  assert.equal(empty.includes('shimmer-text'), false);
  assert.equal(empty.includes('canvas-working'), false);
  assert.match(writing, /Writing/);
  assert.match(writing, /shimmer-text/);
  assert.match(writing, /--worker:var\(--presence-crimson\)/);
  assert.match(writing, /Kairo is working on this frame/);
  assert.match(building, /shimmer-text/);
  assert.match(building, /Building/);
  assert.match(cancelled, /Build cancelled/);
  assert.equal(cancelled.includes('shimmer-text'), false);
  // A failure with nothing older to show says where and why, and mounts no guest.
  assert.match(failed, /Didn’t build/);
  assert.match(failed, /main\.tsx · line 3/);
  assert.match(failed, /Unexpected token/);
  assert.equal(failed.includes('data-preview-phase'), false);
});

test('a board leaving with its pane mounts no live preview', () => {
  // Spec §4: closing the pane releases the previews. A board that kept handing
  // out slots as the pane shrank would start a guest for frame after frame.
  const built = snapshotOf(
    withBuild(frame('dsg_hey', ACKNOWLEDGED), {
      status: 'ready',
      revisionId: 'rev_01',
      artifactId: 'a'.repeat(64),
      elements: [],
      diagnostics: [],
    }),
  );
  const interacting: BoardInteraction = {
    mode: 'interact',
    selectedFrameIds: ['dsg_hey'],
    interactedFrameId: 'dsg_hey',
  };
  const inPane = (isPresent: boolean) =>
    renderToStaticMarkup(
      createElement(
        PresenceContext.Provider,
        { value: { id: 'utility-pane', isPresent, register: () => () => undefined } },
        board(built, interacting),
      ),
    );

  // The preview's own first paint, which only a frame holding a slot reaches.
  assert.match(inPane(true), /Loading this preview/);
  assert.equal(inPane(false).includes('Loading this preview'), false);
});

test('a selected frame offers Tag in chat only on its chat’s own canvas, and says when it is tagged', () => {
  const picked: BoardInteraction = {
    mode: 'select',
    selectedFrameIds: ['a'],
    interactedFrameId: null,
  };
  const snapshot = snapshotOf(frame('a', ACKNOWLEDGED));
  const onTagFrames = () => undefined;

  const elsewhere = render(snapshot, picked);
  assert.equal(elsewhere.includes('Tag Design a in the chat'), false);
  assert.equal(elsewhere.includes('canvas-frame-tag'), false);
  assert.match(
    render(snapshot, picked, NO_PRESENCE, { onTagFrames }),
    /aria-pressed="false" aria-label="Tag Design a in the chat"/,
  );
  const tagged = render(snapshot, picked, NO_PRESENCE, { onTagFrames, pinnedIds: new Set(['a']) });
  assert.match(tagged, /aria-pressed="true" aria-label="Untag Design a from the chat"/);
  // The label keeps saying so once the frame is no longer selected.
  assert.match(tagged, /data-tagged="true" class="canvas-frame-tag"/);
});

test('a built frame that strays from its kit says so on its label; a strict failure names the rule', () => {
  const finding = (line: number) => ({
    code: 'design_system_color',
    message: `#${String(line)}00 is a hard-coded colour.`,
    file: 'main.tsx',
    line,
  });
  const strays = withBuild(frame('a', ACKNOWLEDGED), {
    status: 'ready',
    revisionId: 'rev_01',
    artifactId: 'art_01',
    elements: [],
    diagnostics: [{ code: 'esbuild_warning', message: 'Unused import.' }, finding(1), finding(2)],
    generation: 2,
  });
  const blocked = withBuild(frame('b', { ...ACKNOWLEDGED, x: 600 }), {
    status: 'failed',
    revisionId: 'rev_01',
    diagnostics: [finding(3)],
    lastWorkingRevisionId: null,
    generation: 2,
  });
  const markup = render(snapshotOf(strays, blocked));

  assert.equal(markup.match(/canvas-frame-kit-notes/g)?.length, 1);
  assert.match(markup, />2 kit notes</);
  assert.match(markup, /Blocked by the Strict design-system rule/);
});
