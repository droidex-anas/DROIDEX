import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import type { NormalizedEvent } from '../../normalize.js';
import type { ChildActivity, ChildStatus } from '@droidex/protocol';
import { taskPollTargetId, taskPrompt } from '../../subagentSignals.js';
import { trimmedString as str } from '../../values.js';
import type { ChildSessionSignal } from '../childSessionSignal.js';
import type { ProviderChildSession } from '../session.js';
import {
  toolCallTally,
  workflowAgentReports,
  workflowAgentTallies,
} from './claudeWorkflowProgress.js';

type SystemMessage = Extract<SDKMessage, { type: 'system' }>;
type TaskStarted = Extract<SystemMessage, { subtype: 'task_started' }>;
type TaskProgress = Extract<SystemMessage, { subtype: 'task_progress' }>;
type TaskUpdated = Extract<SystemMessage, { subtype: 'task_updated' }>;

interface WorkflowRun {
  name: string;
  toolUseId?: string;
  // The agents this run has reported, by their place in its snapshots.
  agentIds: Map<number, string>;
}

// A task that was killed stopped because something asked it to; only a real
// failure wears the failed status.
function taskStatus(status: NonNullable<TaskUpdated['patch']['status']>): ChildStatus {
  return status === 'killed' ? 'paused' : status;
}

// Whether every field this patch would write already holds that value.
function writesNothingNew(known: ChildSessionSignal, patch: Partial<ChildSessionSignal>): boolean {
  return Object.entries(patch).every(([key, value]) =>
    key === 'activity'
      ? known.activity?.preview === (value as ChildActivity | undefined)?.preview
      : known[key as keyof ChildSessionSignal] === value,
  );
}

// The three tools that start a subagent. Their input is the whole brief the
// subagent is given, so a call to one of them is both a spawn correlation and a
// row whose arguments the parent's transcript must not keep in full.
export const isSpawnToolName = (name: string): boolean =>
  name === 'Task' || name === 'Agent' || name === 'Workflow';

export class ClaudeSubagents {
  private readonly children = new Map<string, ChildSessionSignal>();
  private readonly spawnOwners = new Map<string, Set<string>>();
  private readonly workflows = new Map<string, WorkflowRun>();
  private readonly workflowSpawns = new Map<string, boolean>();
  private readonly spawnCalls = new Map<string, { label?: string; prompt?: string }>();
  // Spawn calls whose task_started has not arrived yet, in call order. The
  // CLI may omit the started message's tool_use_id; the oldest unexplained
  // spawn is the only safe inference.
  private readonly unexplainedSpawnToolUseIds: string[] = [];

  beginTurn(): void {
    this.unexplainedSpawnToolUseIds.length = 0;
    // A spawn's result arrives inside the turn that made it, so anything still
    // here belonged to a dead turn.
    this.spawnCalls.clear();
  }

  restore(children: readonly ProviderChildSession[]): void {
    for (const child of children) {
      const toolUseId = child.spawnLink?.kind === 'tool-use' ? child.spawnLink.id : undefined;
      this.update(child.providerSessionId, {
        modelId: child.modelId,
        role: child.role,
        reasoningEffort: child.reasoningEffort,
        status: child.status,
        transcriptAvailable: child.transcriptAvailable,
        toolUseId,
        group: child.group,
      });
      if (toolUseId && child.group && !this.workflowSpawns.has(toolUseId))
        this.workflowSpawns.set(toolUseId, false);
    }
  }

  noteToolUse(name: string, id: string, parentToolUseId: string | null, input: unknown): void {
    if (name === 'Workflow' && !this.workflowSpawns.has(id)) this.workflowSpawns.set(id, false);
    if (!parentToolUseId && isSpawnToolName(name)) {
      this.unexplainedSpawnToolUseIds.push(id);
      const args =
        typeof input === 'object' && input !== null ? (input as Record<string, unknown>) : {};
      this.spawnCalls.set(id, {
        ...(str(args.description) ? { label: str(args.description) } : {}),
        ...(taskPrompt(args) ? { prompt: taskPrompt(args) } : {}),
      });
    }
  }

  // A spawn's tool result is the turn's own acknowledgment of the call. When it
  // is an error and no agent ever started, the spawn died before birth: settle a
  // providerless failed child so the UI placeholder does not work forever. When
  // exactly one agent did start, the error is that agent's ending.
  finishSpawn(toolUseId: string, failed: boolean): NormalizedEvent[] {
    const call = this.spawnCalls.get(toolUseId);
    if (!call) return [];
    this.spawnCalls.delete(toolUseId);
    const unexplained = this.unexplainedSpawnToolUseIds.indexOf(toolUseId);
    if (unexplained >= 0) this.unexplainedSpawnToolUseIds.splice(unexplained, 1);
    if (!failed) return [];
    const owners = this.spawnOwners.get(toolUseId);
    if (owners?.size === 1) {
      const taskId = owners.values().next().value;
      if (taskId) return this.update(taskId, { status: 'failed' });
    }
    if (owners && owners.size > 1) return [];
    return [
      {
        childSession: {
          toolUseId,
          status: 'failed',
          ...call,
          transcriptAvailable: false,
        },
      },
    ];
  }

  dropWorkflowOutput(toolUseId: string | null): boolean {
    if (!toolUseId) return false;
    const warned = this.workflowSpawns.get(toolUseId);
    if (warned === undefined) return false;
    if (!warned) {
      this.workflowSpawns.set(toolUseId, true);
      console.warn(
        `[claude] Workflow spawn ${toolUseId} cannot identify the agent behind its output; only per-agent progress is available.`,
      );
    }
    return true;
  }

  // The agent a call is about, when it is about one. `TaskOutput` and `TaskStop`
  // read and stop background shell commands with the same names they use for
  // agents, so the task id is what tells the two apart: only an id this mapper
  // is already tracking as a child belongs to an agent.
  pollsChildSessionId(name: string, input: unknown): string | undefined {
    const taskId = taskPollTargetId(name, input);
    return taskId !== undefined && this.children.has(taskId) ? taskId : undefined;
  }

  observe(
    toolUseId: string,
    patch: Pick<ChildSessionSignal, 'modelId' | 'transcriptAvailable'>,
  ): NormalizedEvent[] {
    const owners = this.spawnOwners.get(toolUseId);
    if (owners?.size !== 1) return [];
    const taskId = owners.values().next().value;
    if (!taskId) return [];
    const known = this.children.get(taskId);
    // Workflow frames identify the outer spawn, even while only one leaf is known.
    if (!known || known.group) return [];
    return this.updateChanged(taskId, patch);
  }

  map(message: SystemMessage): NormalizedEvent[] {
    switch (message.subtype) {
      case 'task_started':
        return this.started(message);
      case 'task_progress':
        return this.progress(message);
      case 'task_updated':
        return this.updated(message);
      case 'task_notification': {
        // Stopping is something the user did, not something the agent failed
        // at; only a real failure wears the failed status.
        let ended: ChildStatus = 'failed';
        if (message.status === 'completed') ended = 'completed';
        else if (message.status === 'stopped') ended = 'paused';
        const workflow = this.workflows.get(message.task_id);
        if (workflow) {
          this.workflows.delete(message.task_id);
          return this.settleWorkflowAgents(workflow, ended);
        }
        if (!this.children.has(message.task_id)) return [];
        return this.update(message.task_id, {
          ...(message.tool_use_id ? { toolUseId: message.tool_use_id } : {}),
          status: ended,
          ...(ended === 'failed' ? { activity: { preview: message.summary } } : {}),
        });
      }
      // Background task snapshots contain only ids, so they cannot determine outcomes.
      default:
        return [];
    }
  }

  private started(message: TaskStarted): NormalizedEvent[] {
    if (message.ambient || message.skip_transcript) return [];
    if (message.task_type === 'local_workflow') {
      if (message.tool_use_id && !this.workflowSpawns.has(message.tool_use_id))
        this.workflowSpawns.set(message.tool_use_id, false);
      if (message.workflow_name)
        this.workflows.set(message.task_id, {
          name: message.workflow_name,
          toolUseId: this.claimSpawnToolUseId(message.tool_use_id),
          agentIds: new Map(),
        });
      return [];
    }
    if (message.task_type !== 'local_agent' && !message.subagent_type) return [];
    const workflow = this.workflowFor(message.tool_use_id);
    const toolUseId = message.tool_use_id
      ? this.claimSpawnToolUseId(message.tool_use_id)
      : (workflow?.toolUseId ?? this.claimSpawnToolUseId());
    return this.update(message.task_id, {
      toolUseId,
      label: message.description,
      ...(message.prompt ? { prompt: message.prompt } : {}),
      ...(workflow ? { group: workflow.name } : { streamFidelity: 'tool' }),
      status: 'running',
    });
  }

  private progress(message: TaskProgress): NormalizedEvent[] {
    const workflow = this.workflows.get(message.task_id);
    if (workflow) return this.workflowAgents(message, workflow);
    const known = this.children.get(message.task_id);
    if (!known && !message.subagent_type) return [];
    return this.update(message.task_id, {
      ...(!known ? { label: message.description, status: 'running' } : {}),
      ...(message.tool_use_id ? { toolUseId: message.tool_use_id } : {}),
      // The agent's own running total, which belongs to its row rather than to
      // the parent's session totals.
      ...(message.usage.total_tokens ? { tokensUsed: message.usage.total_tokens } : {}),
      activity: { preview: message.summary ?? message.description },
    });
  }

  private updated(message: TaskUpdated): NormalizedEvent[] {
    const { status, description, error } = message.patch;
    const preview = error ?? description;
    const workflow = this.workflows.get(message.task_id);
    if (workflow) {
      if (status !== 'completed' && status !== 'failed' && status !== 'killed') return [];
      this.workflows.delete(message.task_id);
      return this.settleWorkflowAgents(workflow, taskStatus(status));
    }
    if (!this.children.has(message.task_id)) return [];
    return this.update(message.task_id, {
      ...(status ? { status: taskStatus(status) } : {}),
      ...(preview ? { activity: { preview } } : {}),
    });
  }

  private workflowAgents(message: TaskProgress, workflow: WorkflowRun): NormalizedEvent[] {
    const events: NormalizedEvent[] = [];
    for (const { index, agentId, signal } of workflowAgentReports(message)) {
      workflow.agentIds.set(index, agentId);
      events.push(
        ...this.updateChanged(agentId, {
          ...signal,
          toolUseId: workflow.toolUseId,
          group: workflow.name,
          groupRunning: true,
        }),
      );
    }
    for (const { index, toolCalls } of workflowAgentTallies(message)) {
      const agentId = workflow.agentIds.get(index);
      if (agentId && this.children.get(agentId)?.status === 'running')
        events.push(
          ...this.updateChanged(agentId, { activity: { preview: toolCallTally(toolCalls) } }),
        );
    }
    return events;
  }

  // The workflow stopped, so no more agents follow, and nothing more will arrive
  // for one the last snapshot still showed working.
  private settleWorkflowAgents(workflow: WorkflowRun, status: ChildStatus): NormalizedEvent[] {
    return [...workflow.agentIds.values()].flatMap((agentId) =>
      this.update(agentId, {
        groupRunning: false,
        ...(this.children.get(agentId)?.status === 'running' ? { status } : {}),
      }),
    );
  }

  // An explicit id is certain; without one, only the oldest unexplained spawn
  // can be inferred, and an empty queue means no inference at all.
  private claimSpawnToolUseId(explicit?: string): string | undefined {
    if (explicit) {
      const index = this.unexplainedSpawnToolUseIds.indexOf(explicit);
      if (index >= 0) this.unexplainedSpawnToolUseIds.splice(index, 1);
      return explicit;
    }
    return this.unexplainedSpawnToolUseIds.shift();
  }

  private workflowFor(toolUseId: string | undefined): WorkflowRun | undefined {
    for (const workflow of this.workflows.values())
      if (toolUseId && workflow.toolUseId === toolUseId) return workflow;
    // Internal workflow agents may have no tool-use block of their own.
    return !toolUseId && this.workflows.size === 1
      ? this.workflows.values().next().value
      : undefined;
  }

  // A snapshot repeats every agent each time one of them changes, so only what
  // a row would show differently is an event.
  private updateChanged(taskId: string, patch: Partial<ChildSessionSignal>): NormalizedEvent[] {
    const known = this.children.get(taskId);
    return known && writesNothingNew(known, patch) ? [] : this.update(taskId, patch);
  }

  private update(taskId: string, patch: Partial<ChildSessionSignal>): NormalizedEvent[] {
    const known = this.children.get(taskId);
    const child: ChildSessionSignal = {
      transcriptAvailable: false,
      ...known,
      ...patch,
      providerSessionId: taskId,
    };
    if (patch.modelId && patch.modelId !== known?.modelId && !('reasoningEffort' in patch))
      child.reasoningEffort = undefined;
    if (known?.toolUseId !== child.toolUseId) {
      if (known?.toolUseId) {
        const previous = this.spawnOwners.get(known.toolUseId);
        previous?.delete(taskId);
        if (previous?.size === 0) this.spawnOwners.delete(known.toolUseId);
      }
      if (child.toolUseId) {
        let owners = this.spawnOwners.get(child.toolUseId);
        if (!owners) {
          owners = new Set();
          this.spawnOwners.set(child.toolUseId, owners);
        }
        owners.add(taskId);
      }
    }
    this.children.set(taskId, child);
    return [{ childSession: child }];
  }
}
