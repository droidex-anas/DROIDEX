import type { z } from 'zod/v3';
import type { Autonomy, ReasoningEffort } from './sessions.js';
import type {
  automationBridgeEventSchema,
  automationCommandSchema,
  automationExecutionModeSchema,
  automationInputSchema,
  automationProposalMissingFieldSchema,
  automationProposalSchema,
  automationProposalStatusSchema,
  automationRunSchema,
  automationRunSnapshotSchema,
  automationRunStatusSchema,
  automationScheduleSchema,
  automationSchedulerStatusSchema,
  automationSessionOriginSchema,
  automationSnapshotSchema,
  automationTargetSchema,
  automationTriggerSchema,
  normalizedAutomationInputSchema,
  automationSchema,
} from './wire/automations.js';

export type AutomationSchedule = z.infer<typeof automationScheduleSchema>;
export type AutomationTarget = z.infer<typeof automationTargetSchema>;
export type AutomationExecutionMode = z.infer<typeof automationExecutionModeSchema>;
export type AutomationAutonomy = Autonomy;
export type AutomationRunStatus = z.infer<typeof automationRunStatusSchema>;
export type AutomationTrigger = z.infer<typeof automationTriggerSchema>;
export type AutomationReasoningEffort = ReasoningEffort;
export type AutomationInput = z.infer<typeof automationInputSchema>;

/** A validated definition with every default resolved before storage. */
export type NormalizedAutomationInput = z.infer<typeof normalizedAutomationInputSchema>;
export type Automation = z.infer<typeof automationSchema>;
export type AutomationPatch = {
  [Key in keyof AutomationInput]?: AutomationInput[Key] | undefined;
};
export type AutomationRunSnapshot = z.infer<typeof automationRunSnapshotSchema>;
export type AutomationRun = z.infer<typeof automationRunSchema>;
export type AutomationProposalStatus = z.infer<typeof automationProposalStatusSchema>;
export type AutomationProposalMissingField = z.infer<typeof automationProposalMissingFieldSchema>;
export type AutomationProposal = z.infer<typeof automationProposalSchema>;
export type AutomationSessionOrigin = z.infer<typeof automationSessionOriginSchema>;
export type AutomationSchedulerStatus = z.infer<typeof automationSchedulerStatusSchema>;
export type AutomationSnapshot = z.infer<typeof automationSnapshotSchema>;
export type AutomationBridgeEvent = z.infer<typeof automationBridgeEventSchema>;
export type AutomationBridgeCommand = z.infer<typeof automationCommandSchema>;
