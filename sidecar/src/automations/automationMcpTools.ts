import { automationFilesSchema, automationTargetSchema } from '@droidex/protocol/wire';
import { tool } from '@factory/droid-sdk/node';
import { z } from 'zod/v3';
import { autonomySchema, jsonResult, reasoningSchema, safeTool } from '../mcpToolUtils.js';
import { getAutomationManager } from './AutomationManager.js';
import {
  automationTeammateId,
  type Automation,
  type AutomationInput,
  type AutomationPatch,
} from '@droidex/protocol';
import { deriveAutomationTitle } from './title.js';

// A schema shared by several fields would reach the model as a $ref, so each field gets its own.
const timeSchema = () =>
  z
    .string()
    .regex(/^\d{2}:\d{2}$/)
    .describe('Local 24-hour time, HH:mm.');

const scheduleSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('once'),
    runAt: z
      .number()
      .int()
      .positive()
      .describe('Future Unix timestamp in milliseconds. Past times are rejected.'),
  }),
  z.object({ kind: z.literal('hourly'), minute: z.number().int().min(0).max(59) }),
  z.object({ kind: z.literal('daily'), time: timeSchema() }),
  z.object({ kind: z.literal('weekdays'), time: timeSchema() }),
  z.object({
    kind: z.literal('weekly'),
    weekday: z.number().int().min(0).max(6).describe('0 Sunday through 6 Saturday.'),
    time: timeSchema(),
  }),
  z.object({
    kind: z.literal('cron'),
    expression: z.string().min(5).max(120).describe('Standard five-field cron expression.'),
  }),
]);

const [newChat, existingChat] = automationTargetSchema.options;
const titleSchema = z.string().min(1).max(120);
const promptSchema = z
  .string()
  .max(20_000)
  .describe('Instructions for every run. May be empty when files are attached.');
const sharedInput = {
  teammate: z
    .string()
    .trim()
    .min(1)
    .max(40)
    .optional()
    .describe(
      "The name of a saved teammate from session_list that does every run. It brings its own model, reasoning and autonomy, so leave those out. In a teammate's own chat, omit it for that teammate.",
    ),
  // A teammate is given by name, in `teammate`.
  target: z
    .discriminatedUnion('kind', [newChat.omit({ teammateId: true }), existingChat])
    .optional()
    .describe(
      'Use existing-session with the exact appSessionId for a one-time message in that chat. Otherwise each run opens a new chat.',
    ),
  files: automationFilesSchema
    .optional()
    .describe(
      'Absolute regular file paths to snapshot with the prompt. Saved attachments survive source removal.',
    ),
  title: titleSchema
    .optional()
    .describe('Optional short title. DROIDEX derives one from the instructions when omitted.'),
  prompt: promptSchema,
  workspaceCwd: z
    .string()
    .max(4096)
    .nullable()
    .optional()
    .describe(
      'Workspace path. Omit to inherit this chat workspace; pass null for a folder-less chat.',
    ),
  executionMode: z
    .enum(['local', 'worktree'])
    .optional()
    .describe('Use worktree for isolated code-changing work; otherwise use the current checkout.'),
  enabled: z.boolean().optional().describe('Whether the schedule starts active. Defaults to true.'),
  schedule: scheduleSchema.describe(
    'The complete schedule. Examples: {kind:"daily",time:"09:00"}, {kind:"weekdays",time:"08:30"}, or {kind:"weekly",weekday:1,time:"09:00"}.',
  ),
  timezone: z
    .string()
    .optional()
    .describe('IANA timezone such as Asia/Kolkata. Omit to use the device timezone.'),
  modelId: z
    .string()
    .min(1)
    .nullable()
    .optional()
    .describe('Omit to inherit the exact model used by this chat.'),
  reasoningEffort: reasoningSchema
    .nullable()
    .optional()
    .describe('Omit to inherit the reasoning level used by this chat.'),
  autonomy: autonomySchema
    .optional()
    .describe("Omit to inherit this chat's autonomy. Defaults to low for unattended runs."),
};

type ConversationalAutomationInput = Omit<AutomationInput, 'title'> & {
  title?: string | undefined;
  teammate?: string | undefined;
};

export function createAutomationMcpTools(options: {
  appSessionId: () => string;
  forBot: boolean;
  directSchedule?: boolean;
}) {
  const propose = tool(
    'automation_propose',
    [
      'Prepare one DROIDEX automation proposal and show its native review card inside this chat.',
      'Tool path: user request → automation_propose → DROIDEX review card → user edits or confirms.',
      'Use this once for normal conversational scheduling requests. Do not retry after an ok result.',
      'Only prompt and schedule are essential. Omit title to let DROIDEX derive it, and omit workspace, model, reasoning, autonomy, or timezone to inherit the current chat and device settings.',
      'The proposal is not active until the user confirms it on the card.',
      'Never use browser control, app control, shell cron, or launchd as a substitute.',
      'After an ok result, briefly tell the user the card is ready and wait for their confirmation.',
    ].join(' '),
    sharedInput,
    safeTool(async (input: ConversationalAutomationInput) => {
      const proposal = await getAutomationManager().propose(
        completeToolInput(input),
        options.appSessionId(),
      );
      return jsonResult({
        ok: true,
        proposalId: proposal.id,
        state: proposal.missingFields.length > 0 ? 'needs_review' : 'ready',
        missing: proposal.missingFields,
        nextAction: 'wait_for_user_confirmation',
        message: 'DROIDEX displayed the automation review card. Nothing is scheduled yet.',
      });
    }),
  );
  const directSchedule = options.directSchedule === true;
  const createGuidance = createAutomationGuidance(options.forBot, directSchedule);
  return [
    // Bot's conversation and a High/Bypass teammate's own chat schedule directly without a review card.
    ...(options.forBot || directSchedule ? [] : [propose]),
    tool(
      'automation_list',
      'Read compact summaries of saved DROIDEX automations and recent run states.',
      {},
      safeTool(async () => {
        const snapshot = await getAutomationManager().snapshot();
        return jsonResult({
          ok: true,
          automations: snapshot.automations.map((automation) => ({
            id: automation.id,
            title: automation.title,
            files: automation.files,
            enabled: automation.enabled,
            schedule: automation.schedule,
            timezone: automation.timezone,
            ...whoRuns(automation),
            nextRunAt: automation.nextRunAt,
            lastRunStatus: automation.lastRunStatus,
            lastRunError: automation.lastRunError,
          })),
          recentRuns: snapshot.runs.slice(0, 20).map((run) => ({
            id: run.id,
            automationId: run.automationId,
            title: run.automation.title,
            status: run.status,
            trigger: run.trigger,
            requestedAt: run.requestedAt,
            appSessionId: run.appSessionId,
            error: run.error,
          })),
        });
      }),
    ),
    tool(
      'automation_create',
      [
        'Create a DROIDEX automation immediately without a review card.',
        ...createGuidance,
        `Omitted title, workspace, model, reasoning, ${options.forBot ? '' : 'autonomy, '}and timezone inherit or derive from this chat.`,
      ].join(' '),
      options.forBot
        ? { ...sharedInput, autonomy: autonomySchema.optional().describe('Omit for medium.') }
        : sharedInput,
      safeTool(async (input: ConversationalAutomationInput) => {
        const automation = await getAutomationManager().createFromSession(
          completeToolInput(input),
          options.appSessionId(),
          options.forBot,
        );
        // A `once` time that already passed leaves no upcoming run, so the
        // result must not claim the automation is scheduled.
        const scheduled = automation.nextRunAt !== null;
        return jsonResult({
          ok: true,
          automationId: automation.id,
          title: automation.title,
          state: scheduled ? 'scheduled' : 'no_upcoming_run',
          nextRunAt: automation.nextRunAt,
          ...(scheduled
            ? {}
            : {
                message:
                  'The automation was saved but has no upcoming run. Update its schedule to a future time.',
              }),
        });
      }),
    ),
    tool(
      'automation_update',
      'Update an existing DROIDEX automation while preserving fields the user did not ask to change.',
      {
        id: z.string().uuid(),
        title: titleSchema.optional(),
        target: sharedInput.target,
        files: sharedInput.files,
        prompt: promptSchema.optional(),
        workspaceCwd: sharedInput.workspaceCwd,
        executionMode: sharedInput.executionMode,
        enabled: sharedInput.enabled,
        schedule: scheduleSchema.optional(),
        timezone: sharedInput.timezone,
        modelId: z.string().min(1).nullable().optional(),
        reasoningEffort: reasoningSchema.nullable().optional(),
        autonomy: autonomySchema.optional(),
        teammate: sharedInput.teammate,
      },
      safeTool(async (input: { id: string; teammate?: string | undefined } & AutomationPatch) => {
        const { id, teammate, ...patch } = input;
        const automation = await getAutomationManager().update(
          id,
          { ...patch, ...doneBy(teammate) },
          options.forBot,
        );
        return jsonResult({ ok: true, automationId: automation.id, title: automation.title });
      }),
    ),
    tool(
      'automation_set_enabled',
      'Pause or resume a DROIDEX automation.',
      { id: z.string().uuid(), enabled: z.boolean() },
      safeTool(async (input: { id: string; enabled: boolean }) => {
        const automation = await getAutomationManager().setEnabled(
          input.id,
          input.enabled,
          options.forBot,
        );
        return jsonResult({ ok: true, automationId: automation.id, enabled: automation.enabled });
      }),
    ),
    tool(
      'automation_run_now',
      'Run an existing DROIDEX automation now. New chats wait for the automation slot; existing-session messages wait until their target is ready.',
      { id: z.string().uuid() },
      safeTool(async (input: { id: string }) => {
        const run = await getAutomationManager().runNow(input.id, options.forBot);
        return jsonResult({ ok: true, runId: run.id, status: run.status });
      }),
    ),
    tool(
      'automation_delete',
      'Delete a DROIDEX automation only after the user clearly asks to remove it.',
      { id: z.string().uuid() },
      safeTool(async (input: { id: string }) => {
        await getAutomationManager().remove(input.id);
        return jsonResult({ ok: true, deleted: input.id });
      }),
    ),
  ];
}

function createAutomationGuidance(forBot: boolean, directSchedule: boolean): string[] {
  if (forBot) {
    return [
      'Use only for what the user asked to have run on a schedule, in new chats below High or by a saved teammate (pass teammate).',
    ];
  }
  if (directSchedule) {
    return [
      'Use for what the user asked to have run on a schedule.',
      'After an ok result, answer in one sentence naming what and when, with no word about cards or buttons.',
    ];
  }
  return [
    'Use only when this chat is in High autonomy and the user clearly requested direct creation or already confirmed every detail.',
    'Otherwise use automation_propose. Do not call both tools for the same request.',
  ];
}

function completeToolInput(input: ConversationalAutomationInput): AutomationInput {
  const { teammate, ...rest } = input;
  const title = input.title?.trim();
  return {
    ...rest,
    ...doneBy(teammate),
    title:
      title === undefined || title === ''
        ? deriveAutomationTitle(input.prompt, getAutomationManager().teammates.has)
        : title,
  };
}

function doneBy(teammate: string | undefined): Pick<AutomationPatch, 'target'> {
  if (!teammate) return {};
  const { id } = getAutomationManager().teammates.named(teammate);
  return { target: { kind: 'new-session', teammateId: id } };
}

function whoRuns({ target, modelId, reasoningEffort, autonomy }: Automation) {
  const id = automationTeammateId(target);
  if (!id) return { target, modelId, reasoningEffort, autonomy };
  return { teammate: getAutomationManager().teammates.byId(id)?.name ?? 'removed' };
}
