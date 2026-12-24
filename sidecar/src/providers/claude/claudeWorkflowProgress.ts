import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import type { ChildStatus } from '@droidex/protocol';
import { numberValue, objectValue, trimmedString as str } from '../../values.js';
import type { ChildSessionSignal } from '../childSessionSignal.js';

type TaskProgress = Extract<SDKMessage, { type: 'system'; subtype: 'task_progress' }>;

// A workflow's agents never get a `task_started` of their own. The CLI reports
// them on the workflow's `task_progress`, in fields the SDK does not declare: a
// snapshot of every agent whenever one starts or ends, and in between only a
// tally of calls for an agent named by its place in that snapshot.
interface WorkflowAgentReport {
  index: number;
  agentId: string;
  signal: ChildSessionSignal;
}

interface WorkflowAgentTally {
  index: number;
  toolCalls: number;
}

function listed(message: TaskProgress, key: string): Record<string, unknown>[] {
  const entries: unknown = Reflect.get(message, key);
  return Array.isArray(entries)
    ? entries.map(objectValue).filter((entry) => entry !== undefined)
    : [];
}

export const toolCallTally = (count: number): string =>
  `${String(count)} tool ${count === 1 ? 'call' : 'calls'}`;

// 'done' and 'error' are the CLI's only endings, and an agent that has an id
// has left the queue, so anything else is working.
function agentStatus(state: unknown): ChildStatus {
  if (state === 'done') return 'completed';
  return state === 'error' ? 'failed' : 'running';
}

export function workflowAgentReports(message: TaskProgress): WorkflowAgentReport[] {
  return listed(message, 'workflow_progress').flatMap((entry) => {
    const index = numberValue(entry.index);
    // An agent still waiting for a slot has no id yet; it appears when it starts.
    const agentId = str(entry.agentId);
    if (entry.type !== 'workflow_agent' || index === undefined || !agentId) return [];
    const status = agentStatus(entry.state);
    const label = str(entry.label);
    const prompt = str(entry.promptPreview);
    const modelId = str(entry.model);
    const phase = str(entry.phaseTitle);
    const startedAt = numberValue(entry.startedAt);
    const tokensUsed = numberValue(entry.tokens);
    const toolCalls = numberValue(entry.toolCalls);
    const preview =
      str(entry.error) ??
      str(entry.resultPreview) ??
      (toolCalls ? toolCallTally(toolCalls) : undefined);
    const signal: ChildSessionSignal = {
      status,
      // The agent's steps stay in the CLI's own record, which opens with the
      // whole brief; this one is cut short.
      transcriptAvailable: true,
      transcriptHasPrompt: true,
      ...(label ? { label } : {}),
      ...(prompt ? { prompt } : {}),
      ...(modelId ? { modelId } : {}),
      ...(phase ? { phase } : {}),
      ...(startedAt === undefined ? {} : { startedAt }),
      ...(tokensUsed === undefined ? {} : { tokensUsed }),
      ...(preview ? { activity: { preview } } : {}),
    };
    return [{ index, agentId, signal }];
  });
}

export function workflowAgentTallies(message: TaskProgress): WorkflowAgentTally[] {
  return listed(message, 'workflow_agent_tool_calls').flatMap((entry) => {
    const index = numberValue(entry.index);
    const toolCalls = numberValue(entry.toolCalls);
    return index === undefined || !toolCalls ? [] : [{ index, toolCalls }];
  });
}
