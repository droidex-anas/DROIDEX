import type {
  Query,
  SDKControlInterruptResponse,
  SDKMessage,
} from '@anthropic-ai/claude-agent-sdk';

// Control requests the SDK sends at runtime but does not declare.
export type SteeringQuery = Query & {
  interrupt(options: { cancelQueued: boolean }): Promise<SDKControlInterruptResponse | undefined>;
  cancelAsyncMessage(uuid: string): Promise<boolean>;
};

export type SettingsQuery = Query & {
  getSettings(): Promise<{ applied?: { model?: string; ultracodeAvailable?: boolean } }>;
};

// The CLI reports each queued prompt's progress in a frame the SDK does not
// declare either: 'started' when the model takes it in, 'cancelled' when it is
// dropped.
export function commandLifecycle(message: SDKMessage): { uuid: string; state: string } | undefined {
  const frame = message as unknown as { type?: unknown; command_uuid?: unknown; state?: unknown };
  if (
    frame.type !== 'command_lifecycle' ||
    typeof frame.command_uuid !== 'string' ||
    typeof frame.state !== 'string'
  )
    return undefined;
  return { uuid: frame.command_uuid, state: frame.state };
}

function turnFailure(subtype: string, errors: string[]): string {
  // The CLI's own diagnostics are bracketed internals; the subtype is what a
  // user can act on.
  const detail = errors.filter((error) => !error.startsWith('[')).join('\n');
  return detail
    ? `Claude Code ended the turn (${subtype}): ${detail}`
    : `Claude Code ended the turn (${subtype}).`;
}

// The failure a result settles its turn with, if any. The CLI marks a request
// it could not run (logged out, API down) is_error on a 'success' result: a
// failed turn, not an answer. It also marks a turn the model finished when a
// side call failed, such as a rate-limited auto-mode checker; a turn that says
// it completed, with no API error status and no failed sign-in, is answered
// by its text.
export function resultFailure(
  message: Extract<SDKMessage, { type: 'result' }>,
  authFailure?: string,
): Error | undefined {
  if (message.subtype !== 'success') return new Error(turnFailure(message.subtype, message.errors));
  if (!message.is_error) return undefined;
  if (message.terminal_reason === 'completed' && !message.api_error_status && !authFailure)
    return undefined;
  return new Error(authFailure ?? message.result);
}

export function isSlashCommand(text: string): boolean {
  return text.trimStart().startsWith('/');
}

export function answersTurn(
  message: { user_message_uuid?: string; user_message_uuids?: string[] },
  turnId: string,
): boolean {
  // The plural list names every prompt the turn has consumed, so where it
  // exists it is the whole answer: a result that omits this turn's uuid belongs
  // to another turn, whatever the singular field says.
  if (message.user_message_uuids) return message.user_message_uuids.includes(turnId);
  if (message.user_message_uuid !== undefined) return message.user_message_uuid === turnId;
  // Older CLIs stamp neither field; their result can only be this turn's.
  return true;
}
