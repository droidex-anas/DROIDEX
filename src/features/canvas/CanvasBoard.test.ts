// What only the board facade can wire: preview cleanup. Geometry, keyboard
// roving, pointer ownership and annotations are owned by the real-browser board
// smoke.

import assert from 'node:assert/strict';
import test from 'node:test';
import { PresenceContext } from 'framer-motion';
import { createElement, useState } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { CanvasBoard, type CanvasBoardProps } from './CanvasBoard';
import { NO_PRESENCE } from './canvasPresence';
import { DesignPreview } from './DesignPreview';
import type { FrameActions } from './FrameToolbar';
import { PreviewRuns } from './previewRuns';
import { useElementEditor } from './useElementEditor';
import type { BoardInteraction } from './canvasState';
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

function board(snapshot: CanvasSnapshot, interaction: BoardInteraction) {
  return createElement(EditableBoard, {
    snapshot,
    interaction,
    presence: NO_PRESENCE,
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
