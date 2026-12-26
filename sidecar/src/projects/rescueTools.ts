import type { ProviderKind, TranscriptEvent } from '@droidex/protocol';
import { z } from 'zod';

import { parseHandoff, parsePlan, PROJECT_PROSE_GUIDE, renderHandoff } from './formats.js';
import { fileVersion, workerFolder } from './projectFolder.js';
import type { RESCUE_TOOL_NAMES } from './projectMcpPolicy.js';
import { type ProjectService } from './ProjectService.js';
import { bounded } from './projectInputs.js';
import { cut, localTime, projectTool } from './projectTools.js';
import type { ProjectRescue } from './types.js';
import { checkReport, reportInput } from './workerTools.js';
import { harnessNames as names } from '../providers/harnessNames.js';

const PAGE_CHARACTERS = 40_000;
const OUTPUT_CHARACTERS = 2_000;

/** Bound to one rescue session; the transcript it reads is the rescued worker's alone. */
export interface RescueToolPort {
  current(): { appSessionId: string; harness: ProviderKind } | undefined;
  transcript(workerSessionId: string): Promise<readonly TranscriptEvent[]>;
  finished(rescue: ProjectRescue): void;
}

export function rescueTools(
  projectId: string,
  taskId: string,
  projects: ProjectService,
  port: RescueToolPort,
) {
  function current() {
    const task = projects.leadRecord(projectId).tasks.find((t) => t.id === taskId);
    const rescuer = port.current();
    const rescue = task?.rescue;
    const worker = task?.workers.find((w) => w.id === rescue?.workerId);
    if (
      !worker ||
      !rescue ||
      rescue.appSessionId !== rescuer?.appSessionId ||
      worker.appSessionId !== rescue.workerAppSessionId ||
      worker.state !== 'paused'
    )
      throw new Error(`You are no longer the rescue agent on ${taskId}. Nothing was changed.`);
    return { worker, rescuer, rescue };
  }

  const define = projectTool<(typeof RESCUE_TOOL_NAMES)[number], ReturnType<typeof current>>(
    current,
  );
  return [
    define(
      'read_transcript',
      "Read a page of the stopped worker's transcript, oldest entry first.",
      z.object({
        offset: z.number().int().min(0).max(1_000_000),
        limit: z.number().int().min(1).max(200).optional(),
      }),
      async ({ offset, limit = 100 }, { rescue }) => {
        const events = await port.transcript(rescue.workerAppSessionId);
        current();
        return transcriptPage(taskId, events, offset, limit);
      },
    ),
    define(
      'report',
      'Write HANDOFF.md from the transcript and report it to the lead. This ends your run.',
      reportInput.extend({
        message: bounded(1_200).describe(
          `A short plain-English report for the lead: what is verified and what is only claimed. ${PROJECT_PROSE_GUIDE}`,
        ),
      }),
      async (raw, { worker, rescuer }) => {
        const input = checkReport(taskId, raw);
        const checkCurrent = () => {
          if (current().worker !== worker)
            throw new Error(`${taskId} changed. Read the transcript again and report.`);
        };
        const plan = await projects.readPlan(projectId);
        checkCurrent();
        const parsedPlan = plan && parsePlan(plan.content);
        if (!plan || !parsedPlan?.ok || !parsedPlan.value.tasks.some((t) => t.id === taskId))
          throw new Error(`PLAN.md no longer has ${taskId}. Nothing was changed.`);
        const previous = await projects.readHandoff(projectId, taskId, worker.id);
        checkCurrent();
        // A stale handoff is what a rescue replaces, so one that no longer parses is not kept.
        const parsed = previous && parseHandoff(previous.content, taskId);
        const { message, tried_and_dropped: dropped, ...fields } = input;
        const content = renderHandoff(taskId, {
          ...(parsed?.ok ? parsed.value : {}),
          ...fields,
          ...(dropped === undefined ? {} : { 'tried and dropped': dropped }),
          updated: `${localTime(Date.now())}, by the rescue agent (${names[rescuer.harness]}), from the transcript`,
        });
        const edit = {
          worker,
          taskId,
          planVersion: plan.version,
          checkCurrent,
          previous,
          content,
          status: input.status,
        };
        port.finished(await projects.rescueReport(projectId, edit, rescuer, message));
        return {
          task: taskId,
          rescued: true,
          handoff_path: `${workerFolder(taskId, worker.id)}/HANDOFF.md`,
          handoff_version: fileVersion(content),
          next: 'Stop here; the lead has your report.',
        };
      },
    ),
  ];
}

function transcriptPage(
  taskId: string,
  events: readonly TranscriptEvent[],
  offset: number,
  limit: number,
) {
  const entries = events.flatMap((event) => {
    const entry = entryText(event);
    return entry === undefined ? [] : [entry];
  });
  const page: string[] = [];
  let size = 0;
  let next = offset;
  for (; next < entries.length && next < offset + limit; next++) {
    const entry = cut(`[${String(next)}] ${entries[next]}`, PAGE_CHARACTERS);
    if (page.length && size + entry.length + 2 > PAGE_CHARACTERS) break;
    page.push(entry);
    size += entry.length + 2;
  }
  return {
    task: taskId,
    total_entries: entries.length,
    offset,
    next_offset: next < entries.length ? next : null,
    entries_text: page.join('\n\n'),
  };
}

function entryText(event: TranscriptEvent): string | undefined {
  switch (event.kind) {
    case 'text':
      return `${event.author === 'user' ? 'user' : 'assistant'}: ${event.text ?? ''}`;
    case 'tool_call':
      return `tool call ${event.toolName ?? 'unknown'}: ${cut(JSON.stringify(event.toolArgs ?? {}), OUTPUT_CHARACTERS)}`;
    case 'tool_result':
      return `tool output${event.isError ? ' (error)' : ''}: ${cut(event.text ?? '', OUTPUT_CHARACTERS)}`;
    case 'error':
      return `error: ${event.text ?? ''}`;
    default:
      return undefined;
  }
}
