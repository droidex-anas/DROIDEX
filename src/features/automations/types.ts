import type {
  Autonomy,
  ReasoningEffort,
  Automation,
  AutomationSchedule,
  AutomationTarget,
} from '@droidex/protocol';
import type { ComposerDraftPastedText } from '../composer-drafts/composerDrafts';

export interface AutomationDraft {
  title: string;
  prompt: string;
  target: AutomationTarget;
  files: string[];
  workspaceCwd: string | null;
  executionMode: 'worktree' | 'local';
  enabled: boolean;
  schedule: AutomationSchedule;
  timezone: string;
  modelId: string | null;
  reasoningEffort: ReasoningEffort | null;
  autonomy: Autonomy;
}

export type AutomationEditorState = {
  /** Tells one opening of the editor from the next, whatever is changed in it. */
  opening: string;
  /** Its prompt is the words alone; the texts that go with them are apart. */
  draft: AutomationDraft;
  pastedTexts: readonly ComposerDraftPastedText[];
} & ({ mode: 'create' } | { mode: 'edit'; automation: Automation });
