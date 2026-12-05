import { canvasError } from './canvasError.js';
import { canvasTurnContextSchema, sessionCanvasIntentSchema } from './schema.js';

/** The pinned references one send carries, checked where they cross into the sidecar. */
export function assertCanvasTurnContext(value: unknown): void {
  const parsed = canvasTurnContextSchema.safeParse(value);
  if (parsed.success) return;
  const [issue] = parsed.error.issues;
  throw canvasError('invalid_input', issue.message);
}

export function parseSessionCanvasIntent(command: { canvas: unknown }): unknown {
  if (!('type' in command) || command.type !== 'session.create')
    throw canvasError('invalid_input', 'Canvas intent only applies to session creation.');
  const intent = sessionCanvasIntentSchema.safeParse(command.canvas);
  if (!intent.success)
    throw canvasError('invalid_input', intent.error.issues[0]?.message ?? 'Invalid Canvas intent.');
  return intent.data;
}
