import type { z } from 'zod/v3';
import type { Autonomy, ReasoningEffort } from './sessions.js';
import type {
  automationBridgeEventSchema,
  automationCommandSchema,
  automationExecutionModeSchema,
  automationInputSchema,
  automationProposalMissingFieldSchema,
  automationProposalSchema,
  automationRunSchema,
  automationRunStatusSchema,
  automationScheduleSchema,
  automationSessionOriginSchema,
  automationSnapshotSchema,
  automationTargetSchema,
  automationTriggerSchema,
  normalizedAutomationInputSchema,
  automationSchema,
} from './wire/automations.js';

export type AutomationSchedule = z.infer<typeof automationScheduleSchema>;
export type AutomationTarget = z.infer<typeof automationTargetSchema>;

/** The teammate that does an automation's runs, if one does. */
export function automationTeammateId(target: AutomationTarget): string | undefined {
  return target.kind === 'new-session' ? target.teammateId : undefined;
}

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
export type AutomationRun = z.infer<typeof automationRunSchema>;
export type AutomationProposalMissingField = z.infer<typeof automationProposalMissingFieldSchema>;
export type AutomationProposal = z.infer<typeof automationProposalSchema>;
export type AutomationSessionOrigin = z.infer<typeof automationSessionOriginSchema>;
export type AutomationSnapshot = z.infer<typeof automationSnapshotSchema>;
export type AutomationBridgeEvent = z.infer<typeof automationBridgeEventSchema>;
export type AutomationBridgeCommand = z.infer<typeof automationCommandSchema>;
