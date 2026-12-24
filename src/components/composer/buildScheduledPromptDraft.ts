import type { ProviderKind, SkillInfo } from '@droidex/protocol';
import type { AutomationDraft } from '../../features/automations/types';
import {
  composePrompt,
  promptTextWithVisualize,
  runsAsCompactCommand,
} from '../../lib/composePrompt';
import { isAppTool, promptTextWithTools } from '../../lib/appTools';
import { feedbackDraftFromCommand } from '../../lib/feedbackReport';
import { withPastedTexts, type PastedText } from '../../lib/pastedText';
import { sideChatPromptFromCommand } from '../../lib/sideChats';
import { mentionsForRows } from './composerCatalog';
import { USAGE_COMMAND } from './submitComposerPrompt';

export interface ScheduledPromptDraft {
  input: string;
  pastedTexts: readonly PastedText[];
  /** Library files staged beside the draft; an automation cannot carry them. */
  libraryFileCount: number;
  visualizeSelected: boolean;
  activeSkills: SkillInfo[];
  provider: ProviderKind;
  isFastCommand: boolean;
}

export function buildScheduledPromptDraft({
  draft,
  paths,
  appSessionId,
  runAt,
  timezone,
  defaults,
}: {
  draft: ScheduledPromptDraft;
  paths: string[];
  appSessionId: string;
  runAt: number;
  timezone: string;
  defaults: AutomationDraft;
}): AutomationDraft {
  const { input, pastedTexts, visualizeSelected, activeSkills, provider, isFastCommand } = draft;
  const text = promptTextWithTools(
    promptTextWithVisualize(input.trim(), visualizeSelected),
    activeSkills,
  );
  const promptText = withPastedTexts(text, pastedTexts);
  const skills = activeSkills.filter((row) => !isAppTool(row)).map((skill) => skill.name);
  if (draft.libraryFileCount > 0) {
    throw new Error('Library files cannot be scheduled yet. Remove them, or send this prompt now.');
  }
  if (!promptText && skills.length === 0 && paths.length === 0) {
    throw new Error('Write a prompt or add an attachment first.');
  }
  if (mentionsForRows(provider, activeSkills).length > 0) {
    throw new Error(
      'Apps and plugins cannot be scheduled yet. Remove them, or send this prompt now.',
    );
  }
  if (
    input.trim() === USAGE_COMMAND ||
    isFastCommand ||
    runsAsCompactCommand(text, {
      visualizeSelected,
      skillCount: skills.length,
      fileCount: paths.length + pastedTexts.length,
    }) ||
    feedbackDraftFromCommand(text) ||
    sideChatPromptFromCommand(text) !== null
  ) {
    throw new Error('App commands cannot be scheduled. Write a prompt for the agent instead.');
  }
  return {
    ...defaults,
    title: (input.trim() || skills[0] || pastedTexts[0]?.text || 'Scheduled prompt')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 80),
    prompt: composePrompt(promptText, skills, []),
    files: paths,
    target: { kind: 'existing-session', appSessionId },
    schedule: { kind: 'once', runAt },
    timezone,
  };
}
