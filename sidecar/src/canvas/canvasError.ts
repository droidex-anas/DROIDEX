import type { CanvasDiagnostic, CanvasError, CanvasErrorCode, FrameRect } from '@droidex/protocol';

/** What every expired turn lease answers, wherever it is checked (spec §8). */
export const EXPIRED_TURN = 'That request belongs to a turn that already ended.';
export const UNKNOWN_SCOPE =
  'That scopeId is unknown for this chat. Leave scopeId out to use the current turn; never invent one.';

/** What a failure carries beside its code and message, each only where it applies. */
export interface CanvasErrorDetails {
  /** Where the frame in the way stands now, for a layout conflict. */
  currentRect?: FrameRect;
  /** The kit's newest version, when a design system save names an older base. */
  latestVersion?: number;
  /** The file-and-line problems behind a refusal, such as a kit that does not build. */
  diagnostics?: CanvasDiagnostic[];
  /** The agent's next step, when the throw site knows a better one than its code's. */
  next?: string;
}

/**
 * The only failure Canvas storage and the workspace throw. The message reaches
 * the model and the user, so it names the recovery and never a filesystem path,
 * a stack trace or a payload (spec §8).
 */
export class CanvasCommandError extends Error implements CanvasError {
  readonly currentRect?: FrameRect;
  readonly latestVersion?: number;
  readonly diagnostics?: CanvasDiagnostic[];
  readonly next?: string;

  constructor(
    readonly code: CanvasErrorCode,
    message: string,
    details: CanvasErrorDetails = {},
  ) {
    super(message);
    this.name = 'CanvasCommandError';
    this.currentRect = details.currentRect;
    this.latestVersion = details.latestVersion;
    this.diagnostics = details.diagnostics;
    this.next = details.next;
  }
}

export function canvasError(
  code: CanvasErrorCode,
  message: string,
  details?: CanvasErrorDetails,
): CanvasCommandError {
  return new CanvasCommandError(code, message, details);
}

/** A frame the turn's pinned references leave out (spec §6). */
export function outsidePinnedFrames(): CanvasCommandError {
  return new CanvasCommandError(
    'scope_expired',
    'That frame is outside this turn’s assigned frames.',
    { next: 'Change only the frames the user pinned for this turn, as canvas_read lists them.' },
  );
}

/** A design system save whose base is no longer the kit's newest version. */
export function staleDesignSystemBase(latestVersion: number): CanvasCommandError {
  return new CanvasCommandError(
    'revision_conflict',
    `This design system now has version ${String(latestVersion)}. Read it again and save on top of it.`,
    {
      latestVersion,
      next: `Read version ${String(latestVersion)} with design_system_read, then save your changes again with that baseVersion.`,
    },
  );
}

/** The cause goes to the sidecar log; the caller learns only what to retry. */
export function storageFailure(recovery: string, cause: unknown): CanvasCommandError {
  if (cause instanceof CanvasCommandError) return cause;
  console.error('Canvas storage failure:', cause);
  return new CanvasCommandError('storage_failed', recovery);
}
