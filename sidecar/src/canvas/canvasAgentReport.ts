// What the agent is told about a frame: its identity and place, and a compact
// account of its build with each diagnostic's file and line and the step that
// follows. Element maps and manifest versions stay out, because they cost the
// model thousands of tokens and answer nothing it can act on; an element the
// user picked is told one at a time, when the agent asks for it.
//
// A source change (canvas_write, canvas_edit, design_system_apply) waits a
// bounded time for the build it started and then for an open preview to say
// whether it rendered, so an agent that broke its design hears why inside the
// same call and fixes it in the same turn. The call always ends: a slow build
// is reported as still building, an unconfirmed render as built.

import type { CanvasChangeFeed } from './canvasChangeFeed.js';
import type { CanvasPreviewReports } from './canvasPreviewReports.js';
import type { CanvasWorkspace } from './CanvasWorkspace.js';
import {
  ADHERENCE_CODES,
  isAdherenceDiagnostic,
  isCodeQualityDiagnostic,
} from './canvasDiagnostics.js';
import type {
  CanvasBuildOutcome,
  CanvasDiagnostic,
  CanvasFrame,
  PreviewLayout,
  PreviewReport,
  SourceFiles,
  WriteReceipt,
} from '@droidex/protocol';
import { CANVAS_LIMITS } from './schema.js';

/** The build deadline plus room for a build queued behind the other slots. */
const BUILD_WAIT_MS = CANVAS_LIMITS.buildDeadlineMs + 5_000;

/** How soon an open pane starts the preview of a build it was just sent. */
const PREVIEW_START_MS = 1_500;
/**
 * From the pane's first `loading`: the guest's own ten-second ready deadline,
 * which starts only once the guest is bound, and a moment for its report.
 */
const PREVIEW_RENDER_MS = 13_000;

/** The first few diagnostics are the ones worth fixing; the rest repeat them. */
const REPORTED_DIAGNOSTICS = 8;

export type BuildReport =
  | { status: 'empty'; next: string }
  | { status: 'queued' | 'building'; revisionId: string; next: string }
  | {
      status: 'ready';
      revisionId: string;
      /** True once an open preview painted it; absent when no pane confirmed it. */
      rendered?: true;
      /** What the rendered design has thrown since it painted. */
      errors?: string[];
      warnings?: AgentDiagnostic[];
      /** Where the design strays from its pinned kit under the `guide` rule; it still built. */
      designSystem?: { diagnostics: AgentDiagnostic[]; next: string };
      /** What a reviewer would change in the frame's code; advice, never a build failure. */
      codeQuality?: { diagnostics: AgentDiagnostic[]; next: string };
      /** How the rendered design sits in its frame, as its preview measured it. */
      layout?: LayoutReport;
      next: string;
    }
  | { status: 'render_failed'; revisionId: string; errors: string[]; next: string }
  | {
      status: 'failed';
      revisionId: string;
      diagnostics: AgentDiagnostic[];
      lastWorkingRevisionId: string | null;
      next: string;
    }
  | { status: 'cancelled'; revisionId: string; next: string };

/**
 * The preview's measurements in the frame's CSS pixels, and a note for each
 * thing a screenshot would show is wrong: empty space the design leaves,
 * content spilling past the frame's sides, and text cut off.
 */
interface LayoutReport {
  frame: { width: number; height: number };
  content: { left: number; width: number; height: number };
  scrolls: { x: number; y: number };
  clippedBottom: number;
  clippedText: number;
  notes?: string[];
}

/** Gaps smaller than this are margins, not empty space. */
const EMPTY_SPACE_PX = 48;

function layoutReport(layout: PreviewLayout): LayoutReport {
  const { viewportWidth: width, viewportHeight: height, contentWidth, contentHeight } = layout;
  const notes: string[] = [];
  const emptyRight = width - contentWidth;
  // Centred content leaves a margin on both sides on purpose; a pinned width leaves it on one.
  const pinnedLeft = layout.contentLeft < emptyRight / 2;
  if (emptyRight >= EMPTY_SPACE_PX && contentWidth < width * 0.9 && pinnedLeft)
    notes.push(
      `Content reaches ${String(contentWidth)}px of the ${String(width)}px frame, leaving ${String(emptyRight)}px empty on the right. Let the root fill the width (w-full) instead of a fixed width.`,
    );
  if (layout.overflowX > 0)
    notes.push(
      `Content is ${String(layout.overflowX)}px wider than the frame, so it scrolls sideways or is cut off. Remove fixed widths and column minimums, let rows wrap or stack, and step grids up by breakpoint (grid-cols-1 md:grid-cols-3).`,
    );
  if (layout.clippedBottom > 0)
    notes.push(
      `Content is cut off ${String(layout.clippedBottom)}px below the frame's bottom edge, where no scroll reaches it. Let the page grow (min-h-screen, not h-screen with overflow-hidden) and scroll only inner panels (overflow-y-auto).`,
    );
  const emptyBottom = height - contentHeight;
  if (emptyBottom >= EMPTY_SPACE_PX && contentHeight < height * 0.75)
    notes.push(
      `Content ends ${String(emptyBottom)}px above the frame's bottom edge. Fill the height (min-h-screen, with flex-1 on the main area) unless the space is intended.`,
    );
  if (layout.clippedText > 0)
    notes.push(
      `${String(layout.clippedText)} text ${layout.clippedText === 1 ? 'box cuts' : 'boxes cut'} off its text. Let it wrap or grow, unless it is truncated on purpose.`,
    );
  return {
    frame: { width, height },
    content: { left: layout.contentLeft, width: contentWidth, height: contentHeight },
    scrolls: { x: layout.overflowX, y: layout.overflowY },
    clippedBottom: layout.clippedBottom,
    clippedText: layout.clippedText,
    ...(notes.length > 0 ? { notes } : {}),
  };
}

/** A diagnostic without esbuild's byte column, which no editor position matches. */
type AgentDiagnostic = Pick<CanvasDiagnostic, 'code' | 'message' | 'file' | 'line'>;

export interface AgentFrame {
  designId: string;
  name: string;
  rect: CanvasFrame['rect'];
  layoutVersion: number;
  revisionId: string | null;
  /** Only on a frame the user hid from the board; it can still be read and written. */
  hidden?: true;
  build: BuildReport;
}

export function agentFrame(frame: CanvasFrame, preview: PreviewReport | null): AgentFrame {
  return {
    designId: frame.designId,
    name: frame.name,
    rect: frame.rect,
    layoutVersion: frame.layoutVersion,
    revisionId: frame.revisionId,
    ...(frame.hidden ? { hidden: true as const } : {}),
    build: buildReport(frame, preview),
  };
}

/** `preview` is the pane's latest report on the frame's current revision. */
export function buildReport(frame: CanvasFrame, preview: PreviewReport | null): BuildReport {
  const { build, revisionId } = frame;
  if (revisionId === null)
    return {
      status: 'empty',
      next: 'No source yet. Write main.tsx with canvas_write, expectedRevisionId null.',
    };
  if (build.status === 'ready') return readyReport(revisionId, build.diagnostics, preview);
  if (build.status === 'failed') {
    const diagnostics = build.diagnostics.slice(0, REPORTED_DIAGNOSTICS).map(agentDiagnostic);
    return {
      status: 'failed',
      revisionId,
      diagnostics,
      lastWorkingRevisionId: build.lastWorkingRevisionId,
      next: failedNext(diagnostics, revisionId),
    };
  }
  if (build.status === 'cancelled')
    return {
      status: 'cancelled',
      revisionId,
      next: 'The build was cancelled, so nothing new rendered. Write the frame again to rebuild it.',
    };
  // A restored frame whose artifact is gone waits here until a pane opens it.
  if (build.status === 'pending')
    return {
      status: 'queued',
      revisionId,
      next: 'Not built yet. It builds when a canvas pane shows it; writing it again rebuilds it now.',
    };
  return {
    status: 'building',
    revisionId,
    next: 'Still building. Call canvas_read in a moment for the outcome before revising it.',
  };
}

function readyReport(
  revisionId: string,
  diagnostics: CanvasDiagnostic[],
  preview: PreviewReport | null,
): BuildReport {
  const again = `write again with expectedRevisionId "${revisionId}"`;
  if (preview?.outcome === 'failed')
    return {
      status: 'render_failed',
      revisionId,
      errors: preview.errors,
      next: `It built, but the preview stopped before it rendered. Fix the error and ${again}.`,
    };
  const warnings = diagnostics
    .filter(
      (diagnostic) => !isAdherenceDiagnostic(diagnostic) && !isCodeQualityDiagnostic(diagnostic),
    )
    .slice(0, REPORTED_DIAGNOSTICS)
    .map(agentDiagnostic);
  const designSystem = designSystemReport(diagnostics.filter(isAdherenceDiagnostic));
  const codeQuality = codeQualityReport(diagnostics.filter(isCodeQualityDiagnostic));
  const rendered = preview?.outcome === 'rendered';
  const errors = rendered ? preview.errors : [];
  const layout = rendered && preview.layout ? layoutReport(preview.layout) : undefined;
  const next = readyNext(preview, again, errors.length > 0, layout);
  return {
    status: 'ready',
    revisionId,
    ...(rendered ? { rendered: true as const } : {}),
    ...(errors.length > 0 ? { errors } : {}),
    ...(warnings.length > 0 ? { warnings } : {}),
    ...(designSystem ? { designSystem } : {}),
    ...(codeQuality ? { codeQuality } : {}),
    ...(layout ? { layout } : {}),
    next,
  };
}

function readyNext(
  preview: PreviewReport | null,
  again: string,
  threw: boolean,
  layout: LayoutReport | undefined,
): string {
  if (threw) return `It rendered, then threw. Fix the error and ${again}.`;
  if (layout?.notes)
    return `Built and rendered, but its layout may not fit the frame: fix each layout note that is not intended and ${again}.`;
  if (preview?.outcome === 'rendered') return `Built and rendered. To change it, ${again}.`;
  if (preview?.outcome === 'loading')
    return `Built; its preview is still loading. Call canvas_read in a moment to read whether it rendered.`;
  return `Built; no open preview has confirmed it renders. To change it, ${again}.`;
}

function failedNext(diagnostics: AgentDiagnostic[], revisionId: string): string {
  const fix = `Fix ${place(diagnostics[0])} and write again with expectedRevisionId "${revisionId}".`;
  // Only the canvas's strict rule fails a build on kit findings.
  if (!diagnostics.some(isAdherenceDiagnostic)) return fix;
  return `Strict design-system rule: the frame did not build because it strays from the pinned design system. Use its --ds-* tokens, fonts and primitives where noted, or keep a deliberate change as a --ds-* token override in source. ${fix}`;
}

function codeQualityReport(
  diagnostics: CanvasDiagnostic[],
): { diagnostics: AgentDiagnostic[]; next: string } | undefined {
  if (diagnostics.length === 0) return undefined;
  return {
    diagnostics: diagnostics.slice(0, REPORTED_DIAGNOSTICS).map(agentDiagnostic),
    next: 'Code quality, not a build error: the frame built, but its code is not ready to merge. Fix each note in the named file and write again before you reply.',
  };
}

function designSystemReport(
  diagnostics: CanvasDiagnostic[],
): { diagnostics: AgentDiagnostic[]; next: string } | undefined {
  if (diagnostics.length === 0) return undefined;
  const strays = diagnostics.some((diagnostic) => diagnostic.code !== ADHERENCE_CODES.override);
  return {
    diagnostics: diagnostics.slice(0, REPORTED_DIAGNOSTICS).map(agentDiagnostic),
    next: strays
      ? 'Guide design-system rule: the frame built, and the user sees these as notes on it. This strays from the pinned design system: use its --ds-* tokens, fonts and primitives where noted and write again, or keep a deliberate change as a --ds-* token override in source. If the user asked to explore a new direction, the departure is expected: keep it, with its values as --ds-* overrides rather than literals.'
      : 'The token overrides are kept as deliberate; nothing to change for the design system.',
  };
}

/** What a source change answers: its receipt, and the build its revision settled on. */
export async function writeReport(
  workspace: Pick<CanvasWorkspace, 'changes' | 'previews' | 'snapshot'>,
  canvasId: string | null,
  receipt: WriteReceipt,
): Promise<{ canvasId?: string; receipt: WriteReceipt; build?: BuildReport }> {
  // The workspace refuses a write under a lease with no canvas; this narrows the type.
  if (canvasId === null) return { receipt };
  const frame = await settledFrame(
    workspace.changes,
    () => workspace.snapshot(canvasId).frames.find((entry) => entry.designId === receipt.designId),
    receipt.revisionId,
  );
  if (!frame) return { canvasId, receipt };
  // A newer write moved the frame on; report the build it is on now.
  const preview =
    frame.revisionId === receipt.revisionId && frame.build.status === 'ready'
      ? await renderedPreview(workspace.previews, canvasId, frame)
      : workspace.previews.reportFor(canvasId, frame);
  return { canvasId, receipt, build: buildReport(frame, preview) };
}

/**
 * The open pane's latest word on a frame that just built, once its preview
 * rendered or failed or the wait ran out: null when no pane started a preview
 * soon, `loading` when one never settled. The first `loading` fixes the one
 * deadline, so remounts cannot stretch the call.
 */
function renderedPreview(
  previews: CanvasPreviewReports,
  canvasId: string,
  frame: CanvasFrame,
): Promise<PreviewReport | null> {
  return new Promise((resolve) => {
    const current = previews.reportFor(canvasId, frame);
    if (current && current.outcome !== 'loading') {
      resolve(current);
      return;
    }
    let unsubscribe = (): void => undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let loading = current !== null;
    const finish = (report: PreviewReport | null) => {
      unsubscribe();
      clearTimeout(timer);
      resolve(report);
    };
    // Unref'd like the build wait: a pending report is never why the sidecar stays up.
    const waitFor = (ms: number) => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        finish(previews.reportFor(canvasId, frame));
      }, ms).unref();
    };
    waitFor(loading ? PREVIEW_RENDER_MS : PREVIEW_START_MS);
    unsubscribe = previews.subscribe((reported, report) => {
      if (reported !== canvasId || report.designId !== frame.designId) return;
      if (report.revisionId !== frame.revisionId) return;
      if (report.outcome !== 'loading') finish(report);
      else if (!loading) {
        loading = true;
        waitFor(PREVIEW_RENDER_MS);
      }
    });
  });
}

/**
 * The frame once the build of `revisionId` settles, it is superseded or removed,
 * or the wait runs out; nothing once the workspace closes. Read and subscribed
 * in one tick, so an outcome that landed before the call is read and one that
 * lands after it is heard.
 */
function settledFrame(
  changes: CanvasChangeFeed,
  readFrame: () => CanvasFrame | undefined,
  revisionId: string,
): Promise<CanvasFrame | undefined> {
  return new Promise((resolve) => {
    const current = safely(readFrame);
    if (!current || isSettled(current, revisionId)) {
      resolve(current);
      return;
    }
    const { designId } = current;
    let unsubscribe = (): void => undefined;
    const finish = (frame: CanvasFrame | undefined) => {
      unsubscribe();
      clearTimeout(timer);
      resolve(frame);
    };
    // Unref'd so a write waiting on its build is never why the sidecar stays up.
    const timer = setTimeout(() => {
      finish(safely(readFrame));
    }, BUILD_WAIT_MS).unref();
    unsubscribe = changes.subscribe(
      (change) => {
        if (change.removedDesignIds.includes(designId)) finish(undefined);
        else if (change.builds.some((entry) => entry.designId === designId)) {
          const frame = safely(readFrame);
          if (!frame || isSettled(frame, revisionId)) finish(frame);
        }
      },
      // A closed workspace publishes nothing more, so its last word is the receipt.
      () => {
        finish(undefined);
      },
    );
  });
}

/** Built, failed or cancelled at this revision, or moved past it by a newer write. */
function isSettled(frame: CanvasFrame, revisionId: string): boolean {
  if (frame.revisionId !== revisionId) return true;
  const { build } = frame;
  return (
    (build.status === 'ready' || build.status === 'failed' || build.status === 'cancelled') &&
    build.revisionId === revisionId
  );
}

/** A canvas that closed under the wait has nothing left to report. */
function safely(readFrame: () => CanvasFrame | undefined): CanvasFrame | undefined {
  try {
    return readFrame();
  } catch {
    return undefined;
  }
}

function agentDiagnostic({ code, message, file, line }: CanvasDiagnostic): AgentDiagnostic {
  return { code, message, ...(file ? { file } : {}), ...(line ? { line } : {}) };
}

function place(diagnostic: AgentDiagnostic | undefined): string {
  if (!diagnostic?.file) return 'the source';
  return diagnostic.line ? `${diagnostic.file} line ${String(diagnostic.line)}` : diagnostic.file;
}

/**
 * Where the revision's build found an element, with the lines that write it;
 * undefined when that revision is not the one built or has no such element.
 */
export function agentElement(
  build: CanvasBuildOutcome,
  files: SourceFiles,
  revisionId: string,
  elementId: string,
) {
  if (build.status !== 'ready' || build.revisionId !== revisionId) return undefined;
  const element = build.elements.find((each) => each.elementId === elementId);
  const text = element && files[element.file];
  if (!element || text === undefined) return undefined;
  const { file, line, start, end, tagName, component } = element;
  // The line breaks TypeScript's line map counts, so CR, CRLF and U+2028 sources line up with it.
  const lineBreak = /\r\n|[\n\r\u2028\u2029]/;
  const endLine = line + text.slice(start, end).split(lineBreak).length - 1;
  const source = text
    .split(lineBreak)
    .slice(line - 1, endLine)
    .join('\n');
  return { elementId, file, line, endLine, tagName, component, source };
}
