// How the canvas MCP tools refuse: every failure answers one envelope,
// { ok: false, code, message, next }, where `next` is the step the model takes
// to recover, as a build report's `next` is the step after a build.

import type { DroidTool } from '@factory/droid-sdk/node';
import type { CanvasErrorCode } from '@droidex/protocol';
import { z } from 'zod/v3';
import { canvasError, CanvasCommandError } from './canvasError.js';

/** The recovery each code calls for, unless the failure names a more precise one. */
const NEXT_STEPS: Record<CanvasErrorCode, string> = {
  invalid_input: 'Correct the arguments the message names and call again.',
  invalid_source_path: 'Name source files by relative paths such as main.tsx or ui/Card.tsx.',
  invalid_source: 'Fix the source the message names and call again.',
  revision_conflict: 'Read the current state with canvas_read, then call again against it.',
  stale_revision: 'Read the frame again with canvas_read and call again with its current revision.',
  stale_reference: 'Read the frame again with canvas_read and call again once its build is ready.',
  version_mismatch: 'List the design systems with design_system_read and name a version it lists.',
  preset_read_only: 'Save a copy instead: design_system_save with a new id and from: { copy }.',
  unsupported_import: 'Import a PNG, JPEG, WebP or SVG file under 10 MiB.',
  build_timeout: 'Call again; if it times out again, make the change smaller.',
  capture_unavailable:
    'Unless the message names a scale that fits, do not call again now: rely on the build report, or ask the user to open the canvas in DROIDEX.',
  scope_expired:
    'Call again without a scopeId to use the current turn; if that fails too, the turn has ended, so stop and tell the user.',
  unknown_chat: 'This chat has no canvas access. Tell the user.',
  storage_failed: 'Call again once; if it fails again, tell the user.',
  ambiguous_element: 'Change this element by rewriting its file with canvas_write.',
  invalid_edit: 'Change this element by rewriting its file with canvas_write.',
  unsupported_edit: 'Change this element by rewriting its file with canvas_write.',
  layout_conflict: 'Read the board with canvas_read and choose a free place.',
  not_found: 'Check the id with canvas_read or design_system_read and call again.',
};

function invalidCanvasArguments(error: z.ZodError): CanvasCommandError {
  const issue = error.issues[0];
  const sourcePath = issue.path.includes('files') || issue.path.includes('deletedPaths');
  // A path under files names the model's own files, so only its field is told.
  const field = (sourcePath ? issue.path.slice(0, 1) : issue.path).join('.') || 'input';
  return canvasError(
    sourcePath ? 'invalid_source_path' : 'invalid_input',
    argumentProblem(issue, field),
  );
}

/** What is wrong with one argument, never quoting the value the model sent. */
function argumentProblem(issue: z.ZodIssue, field: string): string {
  if (['custom', 'too_small', 'too_big'].includes(issue.code)) return issue.message;
  if (issue.code === 'invalid_type') return `${field}: ${issue.message}.`;
  if (issue.code === 'unrecognized_keys')
    return `${field}: unknown field ${issue.keys.join(', ')}.`;
  return `${field}: not a valid value. Check the tool schema.`;
}

/** The JSON a failed canvas tool call answers with, whatever threw. */
export function canvasToolFailure(error: unknown): string {
  const failure = canvasFailure(error);
  return JSON.stringify({
    ok: false,
    code: failure.code,
    message: failure.message,
    next: failure.next ?? NEXT_STEPS[failure.code],
    ...(failure.latestVersion === undefined ? {} : { latestVersion: failure.latestVersion }),
    ...(failure.diagnostics ? { diagnostics: failure.diagnostics } : {}),
  });
}

function canvasFailure(error: unknown): CanvasCommandError {
  if (error instanceof CanvasCommandError) return error;
  if (error instanceof z.ZodError) return invalidCanvasArguments(error);
  console.error('Canvas tool failed:', error);
  return canvasError('storage_failed', 'Canvas could not finish that request.');
}

export function validateCanvasTool(entry: DroidTool): DroidTool {
  const schema = z.object(entry.inputSchema ?? {}).strict();
  return {
    ...entry,
    async handler(input) {
      try {
        return await entry.handler(schema.parse(input));
      } catch (error) {
        if (!(error instanceof z.ZodError)) throw error;
        return { isError: true, content: [{ type: 'text', text: canvasToolFailure(error) }] };
      }
    },
  };
}
