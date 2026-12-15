import type { TranscriptEvent } from '@droidex/protocol';

// Each harness's step status, in the three the plan card shows. A cancelled
// step is dropped rather than shown done: the agent never did that work.
const STEP_STATUSES = new Map([
  ['pending', 'pending'],
  ['in_progress', 'in_progress'],
  ['inProgress', 'in_progress'],
  ['completed', 'completed'],
]);

// Claude Code, OpenCode and Devin send their plan as a list of
// `{ content, status }` steps, and Codex's and ACP's plan updates are carried
// the same way. The renderer reads one shape, Droid's TodoWrite snapshot: a
// numbered string with one `[status] text` per line.
export function withTodoSnapshot(event: TranscriptEvent): TranscriptEvent {
  if (event.kind !== 'tool_call' || !/todo/i.test(event.toolName ?? '')) return event;
  const steps = isRecord(event.toolArgs) ? event.toolArgs.todos : undefined;
  if (!Array.isArray(steps)) return event;
  const lines = steps.flatMap((step: unknown) => {
    if (!isRecord(step) || typeof step.content !== 'string') return [];
    const status = STEP_STATUSES.get(String(step.status));
    // One step is one line of the snapshot.
    const text = step.content.replace(/\s+/g, ' ').trim();
    return status && text ? [`[${status}] ${text}`] : [];
  });
  const todos = lines.map((line, index) => `${String(index + 1)}. ${line}`).join('\n');
  return { ...event, toolArgs: { todos } };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}
