import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { createRoot } from 'react-dom/client';
import Toaster from '../../../src/components/ui/Toaster';
import type {
  EditElementInput,
  ElementEdited,
  LayerChange,
  LayerRef,
  ArrangeFramesInput,
  CanvasChange,
  CanvasFrame,
  CanvasSnapshot,
  FrameRect,
  RemoveFramesInput,
  RenameFrameInput,
  SwitchRevisionInput,
  RevisionSummary,
  SourceElement,
  SourceOutline,
  UndoRemovalInput,
  WriteFilesInput,
  WriteReceipt,
} from '@droidex/protocol';
import { applyCanvasChange } from '../../../src/features/canvas/applyCanvasChange';
import {
  BoardHistory,
  recordPlacements,
  revisionEntry,
} from '../../../src/features/canvas/boardHistory';
import {
  offerColumnSlot,
  useColumnSlot,
  useColumnTabs,
} from '../../../src/features/canvas/boardOnScreen';
import { CanvasColumnTabs } from '../../../src/features/canvas/CanvasColumnTabs';
import { CanvasBoard, type CanvasBoardHandle } from '../../../src/features/canvas/CanvasBoard';
import { NO_PRESENCE } from '../../../src/features/canvas/canvasPresence';
import {
  picksElements,
  reduceBoardInteraction,
  SELECT_MODE,
  type BoardInteraction,
} from '../../../src/features/canvas/canvasState';
import {
  columnTabKey,
  isBoardEditor,
  toggledColumnTab,
  type ColumnTab,
} from '../../../src/features/canvas/boardKeys';
import { canvasMessage, CanvasRequestError } from '../../../src/features/canvas/client';
import { DesignPreview } from '../../../src/features/canvas/DesignPreview';
import type { PreviewSelections } from '../../../src/features/canvas/DesignPreview';
import { ExportToProjectDialog } from '../../../src/features/canvas/ExportToProjectDialog';
import {
  syncFramePins,
  toggleFramePins,
  useFramePins,
} from '../../../src/features/canvas/framePins';
import { FrameRemovals } from '../../../src/features/canvas/frameRemovals';
import { layerElements } from '../../../src/features/canvas/layers/layerElements';
import { LayersPanel } from '../../../src/features/canvas/layers/LayersPanel';
import { ComponentsPanel } from '../../../src/features/canvas/palette/ComponentsPanel';
import type { BoardAdd } from '../../../src/features/canvas/palette/useAddToBoard';
import { PreviewRuns } from '../../../src/features/canvas/previewRuns';
import { useElementEditor } from '../../../src/features/canvas/useElementEditor';
import type { FrameActions } from '../../../src/features/canvas/FrameToolbar';
import { type VariantChoice } from '../../../src/features/canvas/variantRequests';
import { variantSetSource, VariantSets } from '../../../src/features/canvas/variantSets';
import {
  elementPins,
  pickElement,
  syncElementPins,
  unpinElements,
  useElementPins,
} from '../../../src/features/canvas/elementPins';

import { initialState, StaticStoreProvider } from '../../../src/hooks/useStore';
import { applyTheme, BUILT_IN_THEMES, normalizeUiSpacing } from '../../../src/lib/theme';
import { subscribeToasts, toast, type ToastItem } from '../../../src/lib/toast';
import '../../../src/index.css';
// The harness mounts the board without the pane that normally brings these in.
import '../../../src/features/canvas/canvasAnimations.css';
import '../../../src/features/canvas/canvasBoard.css';
import '../../../src/features/canvas/canvasBoardSelection.css';
import '../../../src/features/canvas/canvasBoardTools.css';
import '../../../src/features/canvas/canvasPresence.css';

interface BoardHarness {
  calls: ArrangeFramesInput[];
  publish: (designId: string, rect: FrameRect, layoutVersion: number) => void;
  reject: (index: number) => void;
  resolve: (index: number) => void;
  /** Places one arrange's frames the way the sidecar does, and answers. */
  answer: (index: number) => void;
  focusFrame: (frameId: string) => void;
  select: (designIds: string[]) => void;
  interaction: () => BoardInteraction;
  /** A frame joins the open board, the way an agent's create lands. */
  arrive: (designId?: string, rect?: FrameRect) => void;
  /** The pane narrows or widens around the board. */
  resize: (width: number) => void;
  /** Closes the source drawer the way the workspace does, focus included. */
  closeSource: () => void;
  editCalls: EditElementInput[];
  /**
   * Answers one edit with the revision it wrote, and builds that revision. A
   * layer's edit lands on `landed`, or else on its own row.
   */
  /** `landed` names the row the edit lands on; null for none, omitted for its own. */
  answerEdit: (index: number, landed?: string | null) => void;
  /** Refuses one edit as stale, or with `unwritable` as one the source cannot write. */
  refuseEdit: (index: number, unwritable?: string) => void;
  removeCalls: RemoveFramesInput[];
  /** Removes one delete's frames the way the sidecar does, answering `undo_<index>`. */
  answerRemove: (index: number) => void;
  /** Puts the frames that Undo names back. */
  answerUndo: (index: number) => void;
  /** The designs whose history the toolbar read, in order. */
  historyReads: string[];
  /** Answers one history read with two revisions: `rev_01` on `rev_00`. */
  answerHistory: (index: number) => void;
  renameCalls: RenameFrameInput[];
  /** Renames the frame the way the sidecar does, and answers. */
  answerRename: (index: number) => void;
  /** Layers' hides and shows, each answered as it is asked. */
  hideCalls: { designId: string; hidden: boolean }[];
  /** Layers' restacks, back to front, each answered as it is asked. */
  reorderCalls: string[][];
  /** A manifest commit lands on the frame: a build's, or with `name`, a rename from elsewhere. */
  commitManifest: (designId: string, name?: string) => void;
  switchCalls: SwitchRevisionInput[];
  /** Moves the frame's head to the revision one switch names, built, and answers. */
  answerSwitch: (index: number) => void;
  /** Refuses one switch because the frame's head moved. */
  refuseSwitch: (index: number) => void;
  /** The toolbar's dialogs asked for, as `<kind>:<designId>`. */
  dialogs: string[];
  variantCalls: (VariantChoice & { designId: string })[];
  /** Settles one variants request, as its send does. */
  answerVariants: (index: number) => void;
  writeCalls: WriteFilesInput[];
  /** Writes one source the way the sidecar does, as revision `rev_w<index>`, and builds it. */
  answerWrite: (index: number) => void;
  /** The messages of the toasts up now; one that ended is gone even while it fades. */
  toasts: () => string[];
}

declare global {
  interface Window {
    boardHarness: BoardHarness;
  }
}

const NO_WRITES = new Map();
const params = new URLSearchParams(location.search);
const scheme = params.get('scheme') === 'light' ? 'light' : 'dark';
const spacing = normalizeUiSpacing(params.get('spacing'));
applyTheme({
  ...BUILT_IN_THEMES[0][scheme],
  diffStyle: 'soft',
  uiFont: 'system',
  uiFontSize: Number(params.get('font') ?? 14),
  chatFontSize: 16,
  spacing,
  codeFontSize: 13,
  translucentSidebar: false,
  contrast: 100,
});

// Two frames by default, which is what the geometry cases are measured against.
// `?frames=n` adds more in a row below them for the preview-slot budget.
// `?layers=1` gives the board its Layers and Components tools, with the chat
// column beside it open on Layers.
const PLACED: { designId: string; name: string; rect: FrameRect }[] = [
  { designId: 'a', name: 'Design A', rect: { x: 100, y: 50, width: 400, height: 300 } },
  { designId: 'b', name: 'Design B', rect: { x: 650, y: 300, width: 400, height: 300 } },
];
const extra = Math.max(0, Number(params.get('frames') ?? 2) - PLACED.length);
for (let index = 0; index < extra; index += 1) {
  PLACED.push({
    designId: `x${String(index)}`,
    name: `Design X${String(index)}`,
    rect: { x: 100 + index * 450, y: 700, width: 400, height: 300 },
  });
}

// `?edit=1` maps Design A's source to two elements Edit can pick, in the
// build's order: by file, then by start; `?paths=1` adds a literal `<path>`.
const PATH_ELEMENT: SourceElement = {
  elementId: 'el_path',
  file: 'main.tsx',
  start: 100,
  end: 140,
  line: 4,
  tagName: 'path',
  component: 'Card',
  editability: 'literal',
};
const ELEMENTS: SourceElement[] = params.has('edit')
  ? [
      {
        elementId: 'el_card',
        file: 'main.tsx',
        start: 10,
        end: 200,
        line: 2,
        tagName: 'section',
        component: 'Card',
        editability: 'shared',
      },
      {
        elementId: 'el_title',
        file: 'main.tsx',
        start: 40,
        end: 90,
        line: 3,
        tagName: 'h1',
        component: 'Card',
        editability: 'literal',
      },
      ...(params.has('paths') ? [PATH_ELEMENT] : []),
    ]
  : [];
// Its source outline: an instance of Card, which renders the section holding the title.
const OUTLINE: SourceOutline = {
  nodes: params.has('edit')
    ? [
        {
          nodeId: '0000000000000001',
          parentId: null,
          kind: 'instance',
          name: 'Card',
          text: null,
          elementId: null,
          lock: null,
          free: false,
          contentFromProps: false,
          visibility: 'shown',
        },
        {
          nodeId: '0000000000000002',
          parentId: '0000000000000001',
          kind: 'element',
          name: 'section',
          text: null,
          elementId: 'el_card',
          lock: 'shared',
          free: false,
          contentFromProps: false,
          visibility: 'shown',
        },
        {
          nodeId: '0000000000000003',
          parentId: '0000000000000002',
          kind: 'element',
          name: 'h1',
          text: 'Pricing',
          elementId: 'el_title',
          lock: null,
          free: true,
          contentFromProps: false,
          visibility: 'shown',
        },
      ]
    : [],
  truncated: false,
};

// `?moves=1` writes a page whose layers move: main holding a title, a line, a hidden section and
// an image whose own classes decide its display.
const movable = (nodeId: string, parentId: string | null, name: string, text: string | null) => ({
  nodeId,
  parentId,
  kind: 'element' as const,
  name,
  text,
  elementId: `el_${nodeId}`,
  lock: null,
  free: parentId !== null,
  contentFromProps: false,
  visibility: 'shown' as const,
});
const MOVES: SourceOutline = {
  nodes: [
    movable('main', null, 'main', null),
    movable('title', 'main', 'h1', 'Pricing'),
    movable('line', 'main', 'p', 'Start free'),
    { ...movable('section', 'main', 'section', null), visibility: 'hidden' as const },
    { ...movable('image', 'main', 'img', null), visibility: 'display' as const },
  ],
  truncated: false,
};

function built(revisionId: string): CanvasFrame['build'] {
  return {
    status: 'ready',
    generation: 1,
    revisionId,
    artifactId: 'a'.repeat(64),
    elements: ELEMENTS,
    outline: params.has('moves') ? MOVES : OUTLINE,
    diagnostics: [],
  };
}

const initial: CanvasSnapshot = {
  canvasId: 'cv_board',
  sequence: 1,
  annotationsVersion: 0,
  annotations: [],
  frames: PLACED.map((frame): CanvasFrame => {
    // `?variants=1` makes Design B a variant of Design A that its agent has since changed.
    const isVariant = params.has('variants') && frame.designId === 'b';
    return {
      ...frame,
      layoutVersion: 3,
      manifestVersion: 1,
      revisionId: 'rev_01',
      designSystem: { id: 'droidex', version: 1, mode: scheme },
      variantOf: isVariant ? 'a' : null,
      seededRevisionId: isVariant ? 'rev_00' : null,
      hidden: false,
      build: built('rev_01'),
    };
  }),
};
const replies: { resolve: () => void; reject: (error: Error) => void }[] = [];
const calls: ArrangeFramesInput[] = [];
const editCalls: EditElementInput[] = [];
const editReplies: {
  resolve: (edited: ElementEdited) => void;
  reject: (error: Error) => void;
}[] = [];
const removeCalls: RemoveFramesInput[] = [];
const removeReplies: PromiseWithResolvers<string>[] = [];
const undoCalls: UndoRemovalInput[] = [];
const undoReplies: PromiseWithResolvers<CanvasChange>[] = [];
const removedFrames = new Map<string, CanvasFrame[]>();
// What the board is showing, which the history reads the way it reads the client's projection.
const shown = { current: initial };
const history = new BoardHistory();
const arrangeFrames = recordPlacements(
  history,
  initial.canvasId,
  (input: ArrangeFramesInput) => {
    calls.push(input);
    return new Promise<void>((resolve, reject) => replies.push({ resolve, reject }));
  },
  () => shown.current.frames,
);
const removals = new FrameRemovals(
  {
    removeFrames: (_appSessionId, _canvasId, input) => {
      removeCalls.push(input);
      const reply = Promise.withResolvers<string>();
      removeReplies.push(reply);
      return reply.promise;
    },
    undoRemoval: (_appSessionId, _canvasId, input) => {
      undoCalls.push(input);
      const reply = Promise.withResolvers<CanvasChange>();
      undoReplies.push(reply);
      return reply.promise;
    },
  },
  history,
);
const historyReads: string[] = [];
const historyReplies: PromiseWithResolvers<RevisionSummary[]>[] = [];
const renameCalls: RenameFrameInput[] = [];
const hideCalls: BoardHarness['hideCalls'] = [];
const reorderCalls: string[][] = [];
const renameReplies: PromiseWithResolvers<void>[] = [];
const switchCalls: SwitchRevisionInput[] = [];
const switchReplies: PromiseWithResolvers<WriteReceipt>[] = [];
let toasts: ToastItem[] = [];
subscribeToasts((shown) => {
  toasts = shown;
});
/** Every switch, from the toolbar's versions or the board's history, one reply per call. */
function askSwitch(input: SwitchRevisionInput): Promise<WriteReceipt> {
  switchCalls.push(input);
  const reply = Promise.withResolvers<WriteReceipt>();
  switchReplies.push(reply);
  return reply.promise;
}
const dialogs: string[] = [];
// `?project=1` opens the real Export to project dialog too, on the page's own `window.droidex`.
const projectExport: { open: ((frame: CanvasFrame) => void) | null } = { open: null };
const variantCalls: BoardHarness['variantCalls'] = [];
const variantReplies: PromiseWithResolvers<void>[] = [];
const writeCalls: WriteFilesInput[] = [];
const writeReplies: PromiseWithResolvers<WriteReceipt>[] = [];
const variantSets = new VariantSets(
  {
    source: {
      read: (_canvasId, designId) => Promise.resolve({ 'main.tsx': `// ${designId}` }),
      write: (_appSessionId, _canvasId, input) => {
        writeCalls.push(input);
        const reply = Promise.withResolvers<WriteReceipt>();
        writeReplies.push(reply);
        return reply.promise;
      },
    },
    revisions: { switchTo: (_appSessionId, _canvasId, input) => askSwitch(input) },
    snapshotOf: () => shown.current,
  },
  history,
  removals,
);
const frameActions: FrameActions = {
  history: {
    listRevisions: (designId) => {
      historyReads.push(designId);
      const reply = Promise.withResolvers<RevisionSummary[]>();
      historyReplies.push(reply);
      return reply.promise;
    },
    switchRevision: askSwitch,
  },
  canEdit: true,
  rename: (frame, name) => {
    renameCalls.push({
      mutationId: 'rename',
      designId: frame.designId,
      name,
      expectedManifestVersion: frame.manifestVersion,
    });
    const reply = Promise.withResolvers<void>();
    renameReplies.push(reply);
    return reply.promise;
  },
  picksIn: (frame) =>
    elementPins('chat_1').filter(
      ({ canvasId, element }) =>
        canvasId === 'cv_board' &&
        element.designId === frame.designId &&
        element.revisionId === frame.revisionId,
    ),
  makeVariants: (frame, choice) =>
    variantSets.make('cv_board', frame.designId, () => {
      variantCalls.push({ designId: frame.designId, ...choice });
      const reply = Promise.withResolvers<void>();
      variantReplies.push(reply);
      return reply.promise;
    }),
  variantWork: variantSets.viewOf('cv_board'),
  sourceOf: (frame) => variantSetSource(shown.current.frames, frame),
  applyVariant: (variant, source) => variantSets.apply('chat_1', 'cv_board', variant, source),
  saveToLibrary: (frame) => dialogs.push(`save:${frame.designId}`),
  exportImage: (frame) => dialogs.push(`export:${frame.designId}`),
  exportToProject: (frame) => {
    dialogs.push(`project:${frame.designId}`);
    projectExport.open?.(frame);
  },
};

function revision(revisionId: string, sequence: number, author: 'user' | 'agent'): RevisionSummary {
  return {
    revisionId,
    version: sequence,
    sequence,
    author: author === 'user' ? { kind: 'user' } : { kind: 'agent', scopeRef: 'chat_1' },
    mutationKind: sequence === 1 ? 'create' : 'edit',
    state: 'saved',
    createdAt: Date.now() - (3 - sequence) * 3_600_000,
    designSystem: { id: 'droidex', version: 1, mode: scheme },
    buildStatus: 'ready',
  };
}

const readArtifact = () => Promise.resolve({ artifactId: 'a'.repeat(64), html: '<p>Ready</p>' });
const readSource = () => Promise.resolve({ 'main.tsx': '-'.repeat(200) });
// Stable, so the column offers its slot once rather than on every render.
const offerSlot = (slot: HTMLDivElement) => offerColumnSlot('chat_1', slot);
// The harness reads no kit, so the Components tab lists nothing and adds nothing.
const NO_ADD: BoardAdd = { refusal: null, adding: null, failure: null };

function Harness() {
  const [snapshot, setSnapshot] = useState(initial);
  const [interaction, setInteraction] = useState(SELECT_MODE);
  const [width, setWidth] = useState(1000);
  const [sourceOpen, setSourceOpen] = useState<string | null>(null);
  const [exporting, setExporting] = useState<CanvasFrame | null>(null);
  const [columnTab, setColumnTab] = useState<ColumnTab>(params.has('layers') ? 'layers' : 'chat');
  const columnSlot = useColumnSlot('chat_1');
  const columnTabs = useColumnTabs('chat_1');
  const boardArea = useRef<HTMLDivElement>(null);
  const [runs] = useState(() => new PreviewRuns());
  const shownFrames = useMemo(() => snapshot.frames.filter(({ hidden }) => !hidden), [snapshot]);
  const renderPreview = useCallback(
    (frame: CanvasFrame, revisionId: string, selections: PreviewSelections) =>
      params.get('preview') === 'guest' ? (
        <DesignPreview
          canvasId={snapshot.canvasId}
          frame={frame}
          revisionId={revisionId}
          readArtifact={readArtifact}
          reportPreview={() => undefined}
          selections={selections}
        />
      ) : (
        <button
          type="button"
          data-harness-preview={frame.designId}
          style={{ width: '100%', height: '100%' }}
        >
          {frame.name} preview
        </button>
      ),
    [snapshot.canvasId],
  );
  const editor = useElementEditor({
    canvasId: snapshot.canvasId,
    frames: shownFrames,
    runs,
    active: interaction.mode === 'edit',
    hovering: picksElements(interaction.mode),
    onEditElement: async (input) => {
      editCalls.push(input);
      const edited = await new Promise<ElementEdited>((resolve, reject) =>
        editReplies.push({ resolve, reject }),
      );
      // `?paths=1` makes each edit a step of the board's history, as the mount does.
      const { designId, revisionId } =
        'element' in input.edit ? input.edit.element : input.edit.layer;
      const frame = shown.current.frames.find((each) => each.designId === designId);
      if (params.has('paths') && frame)
        history.record(
          shown.current.canvasId,
          revisionEntry(
            askSwitch,
            { designId, name: frame.name },
            revisionId,
            edited.receipt.revisionId,
          ),
        );
      return edited;
    },
  });
  const elements = layerElements(runs, editor, interaction, setInteraction);
  const editLayer = (layer: LayerRef, change: LayerChange) =>
    editor.editLayer(layer, change).catch((refusal: unknown) => {
      toast.error(canvasMessage(refusal));
      return null;
    });
  if (params.has('project')) projectExport.open = setExporting;
  const tagged = useFramePins('chat_1');
  const picks = useElementPins('chat_1');
  const board = useRef<CanvasBoardHandle>(null);
  const live = useRef(interaction);
  live.current = interaction;
  shown.current = snapshot;
  useEffect(() => {
    syncElementPins('chat_1', snapshot);
    return syncFramePins('chat_1', snapshot);
  }, [snapshot]);
  /** A change as the sidecar sends one: the frames without their builds, and the builds of `rebuilt` alone. */
  const change = (
    frames: CanvasFrame[],
    removedDesignIds: string[],
    rebuilt: CanvasFrame[] = [],
  ): CanvasChange => ({
    canvasId: shown.current.canvasId,
    sequence: shown.current.sequence + 1,
    frames: frames.map(({ build: _build, ...fields }) => fields),
    builds: rebuilt.map(({ designId, build }) => ({ designId, build })),
    removedDesignIds,
  });
  const apply = (current: CanvasSnapshot, next: CanvasChange): CanvasSnapshot => {
    const applied = applyCanvasChange(current, next);
    if (!applied)
      throw new Error('The harness sent a frame the board does not hold without its build.');
    return applied;
  };
  window.boardHarness = {
    calls,
    publish: (designId, rect, layoutVersion) => {
      setSnapshot((current) => ({
        ...current,
        sequence: current.sequence + 1,
        frames: current.frames.map((frame) =>
          frame.designId === designId ? { ...frame, rect, layoutVersion } : frame,
        ),
      }));
    },
    reject: (index) => replies[index].reject(new Error('Arrange rejected')),
    resolve: (index) => replies[index].resolve(),
    answer: (index) => {
      const placed = shown.current.frames.flatMap((frame) => {
        const placement = calls[index].frames.find((each) => each.designId === frame.designId);
        if (!placement) return [];
        return [
          { ...frame, rect: placement.rect, layoutVersion: placement.expectedLayoutVersion + 1 },
        ];
      });
      // The client's projection holds the answer before React renders it, and
      // the history reads it as soon as the reply settles.
      shown.current = apply(shown.current, change(placed, []));
      setSnapshot(shown.current);
      replies[index].resolve();
    },
    focusFrame: (frameId) => {
      if (!board.current) throw new Error('Missing board focus handle');
      board.current.focusFrame(frameId);
    },
    select: (designIds) => {
      setInteraction({ mode: 'select', selectedFrameIds: designIds, interactedFrameId: null });
    },
    interaction: () => live.current,
    resize: setWidth,
    closeSource: () => {
      const opener = sourceOpen;
      setSourceOpen(null);
      if (opener) requestAnimationFrame(() => board.current?.focusLabel(opener));
    },
    arrive: (designId = 'arrived', rect = { x: 100, y: 650, width: 400, height: 300 }) => {
      setSnapshot((current) => ({
        ...current,
        sequence: current.sequence + 1,
        frames: [
          ...current.frames,
          { ...current.frames[0], designId, name: `Design ${designId}`, rect },
        ],
      }));
    },
    editCalls,
    answerEdit: (index, landed) => {
      const { edit } = editCalls[index];
      const { designId } = 'element' in edit ? edit.element : edit.layer;
      const revisionId = `rev_0${String(index + 2)}`;
      // Every revision's outline is the same, so a layer lands on its own row unless told otherwise.
      const ownRow = 'layer' in edit ? edit.layer.nodeId : null;
      editReplies[index].resolve({
        receipt: { designId, revisionId, sequence: index + 2 },
        landed: landed === undefined ? ownRow : landed,
      });
      setSnapshot((current) => ({
        ...current,
        sequence: current.sequence + 1,
        frames: current.frames.map((frame) =>
          frame.designId === designId ? { ...frame, revisionId, build: built(revisionId) } : frame,
        ),
      }));
    },
    refuseEdit: (index, unwritable) =>
      editReplies[index].reject(
        unwritable === undefined
          ? new CanvasRequestError('stale_reference', 'This element changed. Pick it again.')
          : new CanvasRequestError('invalid_edit', unwritable),
      ),
    removeCalls,
    answerRemove: (index) => {
      const { designIds } = removeCalls[index];
      const undoId = `undo_${String(index)}`;
      removedFrames.set(
        undoId,
        shown.current.frames.filter((frame) => designIds.includes(frame.designId)),
      );
      setSnapshot(apply(shown.current, change([], designIds)));
      removeReplies[index].resolve(undoId);
    },
    answerUndo: (index) => {
      const frames = removedFrames.get(undoCalls[index].undoId) ?? [];
      const restored = change(frames, [], frames);
      setSnapshot(apply(shown.current, restored));
      undoReplies[index].resolve(restored);
    },
    historyReads,
    answerHistory: (index) =>
      historyReplies[index].resolve([
        revision('rev_01', 2, 'user'),
        revision('rev_00', 1, 'agent'),
      ]),
    renameCalls,
    hideCalls,
    reorderCalls,
    answerRename: (index) => {
      const { designId, name } = renameCalls[index];
      const renamed = shown.current.frames
        .filter((frame) => frame.designId === designId)
        .map((frame) => ({ ...frame, name, manifestVersion: frame.manifestVersion + 1 }));
      setSnapshot(apply(shown.current, change(renamed, [])));
      renameReplies[index].resolve();
    },
    commitManifest: (designId, name) => {
      const committed = shown.current.frames
        .filter((frame) => frame.designId === designId)
        .map((frame) => ({
          ...frame,
          name: name ?? frame.name,
          manifestVersion: frame.manifestVersion + 1,
        }));
      setSnapshot(apply(shown.current, change(committed, [])));
    },
    switchCalls,
    answerSwitch: (index) => {
      const { designId, revisionId } = switchCalls[index];
      const frames = shown.current.frames
        .filter((frame) => frame.designId === designId)
        .map((frame) => ({ ...frame, revisionId, build: built(revisionId) }));
      const switched = change(frames, [], frames);
      setSnapshot(apply(shown.current, switched));
      switchReplies[index].resolve({ designId, revisionId, sequence: switched.sequence });
    },
    refuseSwitch: (index) =>
      switchReplies[index].reject(new CanvasRequestError('revision_conflict', 'The head moved.')),
    dialogs,
    variantCalls,
    answerVariants: (index) => {
      variantReplies[index].resolve();
    },
    writeCalls,
    answerWrite: (index) => {
      const { designId } = writeCalls[index];
      const revisionId = `rev_w${String(index)}`;
      const written = shown.current.frames
        .filter((frame) => frame.designId === designId)
        .map((frame) => ({ ...frame, revisionId, build: built(revisionId) }));
      setSnapshot(apply(shown.current, change(written, [], written)));
      writeReplies[index].resolve({ designId, revisionId, sequence: index + 2 });
    },
    toasts: () => toasts.map((shown) => shown.message),
  };
  // As the app's mount does: the keyboard goes back to the frame's label, else the board.
  const focusBoard = (designId: string | undefined) => {
    if (designId !== undefined && shownFrames.some((frame) => frame.designId === designId)) {
      board.current?.focusLabel(designId);
      return;
    }
    document.querySelector<HTMLElement>('[data-board-mode]')?.focus();
  };
  return (
    // No right padding: a 1280 px window holds the board and the column beside it.
    <div style={{ padding: '24px 0 24px 24px' }}>
      <button type="button" id="outside" aria-pressed={interaction.selectedFrameIds.length > 0}>
        Outside board
      </button>
      <div style={{ display: 'flex', marginTop: 12 }}>
        <div
          ref={boardArea}
          data-canvas-board
          style={{ position: 'relative', display: 'flex', flexShrink: 0, width, height: 800 }}
          onKeyDown={(event) => {
            const tab = columnTabKey(event);
            if (!tab || isBoardEditor(event.target)) return;
            event.preventDefault();
            setColumnTab(toggledColumnTab(columnTab, tab));
          }}
        >
          {columnSlot &&
            createPortal(
              <CanvasColumnTabs appSessionId="chat_1" tab={columnTab} onTab={setColumnTab}>
                {columnTab === 'components' ? (
                  <ComponentsPanel
                    kit={undefined}
                    chatId={null}
                    add={NO_ADD}
                    onAdd={() => undefined}
                    onLeave={() => {
                      focusBoard(
                        interaction.selectedFrameIds.at(0) ??
                          editor.selection?.draft.element.designId,
                      );
                    }}
                  />
                ) : (
                  <LayersPanel
                    board={boardArea}
                    frames={snapshot.frames}
                    selectedFrameIds={interaction.selectedFrameIds}
                    agentWorking={false}
                    elements={elements}
                    onRename={frameActions.rename}
                    onSetHidden={(frame, hidden) => {
                      hideCalls.push({ designId: frame.designId, hidden });
                      setSnapshot(apply(shown.current, change([{ ...frame, hidden }], [])));
                    }}
                    onReorder={(designIds) => {
                      reorderCalls.push(designIds);
                      setSnapshot(apply(shown.current, { ...change([], []), order: designIds }));
                    }}
                    onEditLayer={editLayer}
                    onHistory={(step) =>
                      step === 'undo'
                        ? history.undo(snapshot.canvasId)
                        : history.redo(snapshot.canvasId)
                    }
                    onPick={(designId, additive) => {
                      setInteraction(
                        reduceBoardInteraction(interaction, { type: 'pick', designId, additive }),
                      );
                    }}
                    onFocusFrame={(designId) => board.current?.focusFrame(designId)}
                    onLeave={(designId) => board.current?.focusLabel(designId)}
                    onClose={() => {
                      setColumnTab('chat');
                    }}
                  />
                )}
              </CanvasColumnTabs>,
              columnSlot,
            )}
          <CanvasBoard
            ref={board}
            column={
              params.has('layers')
                ? {
                    shown: columnTab,
                    onToggle: (tab) => {
                      setColumnTab(toggledColumnTab(columnTab, tab));
                    },
                  }
                : undefined
            }
            snapshot={snapshot}
            interaction={interaction}
            presence={NO_PRESENCE}
            writes={NO_WRITES}
            readSource={readSource}
            onInteractionChange={setInteraction}
            renderPreview={renderPreview}
            onArrangeFrames={arrangeFrames}
            onAnnotate={() => new Promise<void>(() => undefined)}
            runs={runs}
            editor={editor}
            onOpenSource={setSourceOpen}
            onRemoveFrames={(frames) => removals.remove('chat_1', snapshot.canvasId, frames)}
            onHistory={(step) =>
              step === 'undo' ? history.undo(snapshot.canvasId) : history.redo(snapshot.canvasId)
            }
            pinnedIds={new Set(tagged.map((pin) => pin.designId))}
            onTagFrames={(designIds) => {
              const frames = snapshot.frames.filter((frame) => designIds.includes(frame.designId));
              toggleFramePins('chat_1', snapshot.canvasId, frames);
            }}
            // `?design=1` gives the board a chat to point at elements, as the chat's own canvas has.
            design={
              params.has('design')
                ? {
                    chatId: 'chat_1',
                    pins: picks,
                    pick: (frame, element, additive) =>
                      pickElement('chat_1', snapshot.canvasId, frame, element, additive),
                    clear: () => {
                      unpinElements('chat_1');
                    },
                    seed: () => undefined,
                  }
                : undefined
            }
            frameActions={frameActions}
          />
          {sourceOpen && (
            <aside data-harness-source={sourceOpen} style={{ width: 280, flexShrink: 0 }}>
              Source of {sourceOpen}
            </aside>
          )}
        </div>
        {/* The chat column beside the board, as ChatView lays it out: the row
            the board lays its tabs in, the transcript under them, which takes
            the tabs' keys, and the composer's place. */}
        <aside
          data-harness-column
          style={{
            display: 'flex',
            flexDirection: 'column',
            flexShrink: 0,
            width: 256,
            height: 800,
          }}
        >
          <div
            style={{
              position: 'relative',
              display: 'flex',
              flexDirection: 'column',
              flex: 1,
              minHeight: 0,
            }}
            onKeyDown={columnTabs?.onKeyDown}
          >
            <div className="row-open">
              <div>
                <div ref={offerSlot} className="h-9" />
              </div>
            </div>
            <div
              data-harness-transcript
              inert={columnTabs !== null && columnTabs.shown !== 'chat'}
              style={{ flex: 1 }}
            >
              <button type="button">Copy message</button>
            </div>
          </div>
          <div data-harness-composer />
        </aside>
      </div>
      {exporting?.revisionId && (
        <ExportToProjectDialog
          appSessionId="chat_1"
          canvasId={snapshot.canvasId}
          revision={{ designId: exporting.designId, revisionId: exporting.revisionId }}
          frameName={exporting.name}
          onClose={() => {
            setExporting(null);
          }}
        />
      )}
      <Toaster />
    </div>
  );
}

const root = document.getElementById('root');
if (!root) throw new Error('Missing harness root');
createRoot(root).render(
  <StaticStoreProvider
    state={{ ...initialState, theme: { ...initialState.theme, spacing } }}
    dispatch={() => undefined}
  >
    <Harness />
  </StaticStoreProvider>,
);
