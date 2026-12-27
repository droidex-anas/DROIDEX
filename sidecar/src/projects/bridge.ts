import { z } from 'zod/v3';
import { PROJECT_HARNESSES, type ProjectEvent, type ServerEvent } from '@droidex/protocol';

import type { ProjectRuntime } from './ProjectRuntime.js';
import type { ProjectService } from './ProjectService.js';

const id = z.string().min(1).max(200);
const requestId = { requestId: id };
const project = { ...requestId, projectId: id };
const path = z.string().min(1).max(200);
const message = z.string().trim().min(1).max(20_000);
const lead = z.object({ provider: z.enum(PROJECT_HARNESSES), modelId: id.optional() }).strict();
const commandSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('projects.list') }).strict(),
  z
    .object({
      type: z.literal('project.create'),
      ...requestId,
      name: z.string().max(200),
      goal: z.string().max(20_000),
      cwd: z.string().min(1).max(4_096),
      lead,
    })
    .strict(),
  z.object({ type: z.literal('project.read'), ...project }).strict(),
  z.object({ type: z.literal('project.rename'), ...project, name: z.string().max(200) }).strict(),
  z.object({ type: z.literal('project.lead.set'), ...project, lead }).strict(),
  z.object({ type: z.literal('project.archive'), ...project, archived: z.boolean() }).strict(),
  z.object({ type: z.literal('project.delete'), ...project }).strict(),
  z.object({ type: z.literal('project.files.list'), ...project }).strict(),
  z.object({ type: z.literal('project.message'), ...project, text: message }).strict(),
  z
    .object({ type: z.literal('project.answer'), ...project, waitingId: id, answer: message })
    .strict(),
  z.object({ type: z.literal('project.plan.read'), ...project }).strict(),
  z.object({ type: z.literal('project.file.read'), ...project, path }).strict(),
  z
    .object({
      type: z.literal('project.file.write'),
      ...project,
      path,
      content: z.string().max(1_000_000),
      baseVersion: id.optional(),
    })
    .strict(),
]);

type Command = Exclude<z.infer<typeof commandSchema>, { type: 'projects.list' }>;
type Reply = Exclude<ProjectEvent, { type: 'projects.snapshot' }>;
interface Projects {
  projects: ProjectService;
  runtime: Pick<
    ProjectRuntime,
    'answerGate' | 'answerFailure' | 'recordAnswer' | 'setLead' | 'archive' | 'delete'
  >;
}

/**
 * Answers Projects commands from the window and Remote browsers. A request id
 * sent twice with the same command gets the first reply again instead of
 * running twice, so a client may resend after a reconnect. Only the last 128
 * requests are remembered.
 */
export function createProjectCommandHandler(
  ready: () => Promise<Projects>,
  emit: (event: ServerEvent) => void,
): (command: unknown) => Promise<boolean> {
  const requests = new Map<string, { input: string; reply: Promise<Reply>; settled: boolean }>();
  return async (value) => {
    if (!isProjectRequest(value)) return false;
    const parsed = commandSchema.safeParse(value);
    if (!parsed.success) {
      const parsedRequestId = id.safeParse(value.requestId);
      if (parsedRequestId.success)
        emit(failure(value.type, parsedRequestId.data, 'Invalid Projects command.'));
      else
        emit({
          type: 'error',
          code: 'project.invalid_command',
          message: 'Invalid Projects command.',
        });
      return true;
    }
    const command = parsed.data;
    if (command.type === 'projects.list') {
      try {
        emit({ type: 'projects.snapshot', projects: (await ready()).projects.list() });
      } catch (error) {
        emit({ type: 'error', code: 'project.load_failed', message: errorMessage(error) });
      }
      return true;
    }
    const serialized = JSON.stringify(command);
    let request = requests.get(command.requestId);
    if (request && request.input !== serialized) {
      emit(
        failure(
          command.type,
          command.requestId,
          'Request identity was reused with different arguments.',
        ),
      );
      return true;
    }
    if (!request) {
      for (const [key, entry] of requests) {
        if (requests.size < 128) break;
        if (entry.settled) requests.delete(key);
      }
      if (requests.size >= 128) {
        emit(failure(command.type, command.requestId, 'Too many pending Projects requests.'));
        return true;
      }
      const reply = runCommand(ready, command);
      const entry = { input: serialized, reply, settled: false };
      requests.set(command.requestId, entry);
      void reply.then(() => {
        entry.settled = true;
      });
      request = entry;
    }
    emit(await request.reply);
    return true;
  };
}

async function runCommand(ready: () => Promise<Projects>, command: Command): Promise<Reply> {
  const { requestId } = command;
  try {
    const { projects, runtime } = await ready();
    switch (command.type) {
      case 'project.create': {
        const { name, goal, cwd, lead } = command;
        const { provider, modelId } = lead;
        const project = await projects.create({
          name,
          goal,
          cwd,
          lead: modelId === undefined ? { provider } : { provider, modelId },
        });
        // The goal is the user's first message, and it starts the lead.
        if (goal.trim()) await projects.queueWake(project.id, { kind: 'message', text: goal });
        return { type: 'project.result', requestId, ok: true, project: projects.read(project.id) };
      }
      case 'project.read':
        return {
          type: 'project.result',
          requestId,
          ok: true,
          project: projects.read(command.projectId),
        };
      case 'project.rename': {
        const project = await projects.rename(command.projectId, command.name);
        return { type: 'project.result', requestId, ok: true, project };
      }
      case 'project.lead.set': {
        const { provider, modelId } = command.lead;
        const project = await runtime.setLead(
          command.projectId,
          modelId === undefined ? { provider } : { provider, modelId },
        );
        return { type: 'project.result', requestId, ok: true, project };
      }
      case 'project.archive': {
        const project = await runtime.archive(command.projectId, command.archived);
        return { type: 'project.result', requestId, ok: true, project };
      }
      case 'project.delete':
        await runtime.delete(command.projectId);
        return { type: 'project.result', requestId, ok: true };
      case 'project.files.list': {
        const files = await projects.files(command.projectId);
        return { type: 'project.files.result', requestId, ok: true, files };
      }
      case 'project.message':
        await projects.queueWake(command.projectId, { kind: 'message', text: command.text });
        return { type: 'project.result', requestId, ok: true };
      case 'project.answer': {
        const { projectId, waitingId, answer } = command;
        const item = projects.find(projectId)?.waiting.find(({ id }) => id === waitingId);
        let prompt = item?.text;
        const options: readonly string[] = item?.options ?? [];
        const tapped = options.includes(answer);
        // A gate goes back to the worker that asked, never to the lead; a
        // failure's one-tap choice is carried out by DROIDEX.
        if (item?.kind === 'failure' && item.choices)
          await runtime.answerFailure(projectId, waitingId, answer);
        else if (item?.kind !== 'gate') await projects.answer(projectId, waitingId, answer);
        else if (answer === 'Approve' || answer === 'Deny')
          prompt = await runtime.answerGate(projectId, waitingId, answer);
        else throw new Error('Answer Approve or Deny.');
        // The user's own words, and any answer to a question, reach the lead
        // in a wake, which its chat shows; a tap, a gate's included, is kept in
        // the lead's chat here.
        if (prompt && tapped && item?.kind !== 'question')
          runtime.recordAnswer(projectId, prompt, answer);
        return { type: 'project.result', requestId, ok: true };
      }
      case 'project.plan.read': {
        const plan = await projects.plan(command.projectId);
        return { type: 'project.plan.result', requestId, ok: true, plan };
      }
      case 'project.file.read': {
        const file = await projects.readFile(command.projectId, command.path);
        return { type: 'project.file.result', requestId, ok: true, path: command.path, ...file };
      }
      case 'project.file.write': {
        const { projectId, path, content, baseVersion } = command;
        const version = await projects.writeFile(projectId, path, content, baseVersion);
        return { type: 'project.file.result', requestId, ok: true, path, content, version };
      }
    }
  } catch (error) {
    return failure(command.type, command.requestId, errorMessage(error));
  }
}

function failure(commandType: string, requestId: string, error: string): Reply {
  return { type: resultType(commandType), requestId, ok: false, error };
}

function resultType(commandType: string): Reply['type'] {
  switch (commandType) {
    case 'project.files.list':
      return 'project.files.result';
    case 'project.file.read':
    case 'project.file.write':
      return 'project.file.result';
    case 'project.plan.read':
      return 'project.plan.result';
    default:
      return 'project.result';
  }
}

function errorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.slice(0, 8_192) || 'Projects command failed.';
}

function isProjectRequest(value: unknown): value is { type: string } & Record<string, unknown> {
  if (!value || typeof value !== 'object' || !('type' in value) || typeof value.type !== 'string')
    return false;
  return value.type.startsWith('project.') || value.type.startsWith('projects.');
}
