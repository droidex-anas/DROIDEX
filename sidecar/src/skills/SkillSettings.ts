import type { ServerEvent, SkillCommand } from '@droidex/protocol';

import { readSkills, switchesOf } from './readSkills.js';
import { shareSkill } from './shareSkill.js';
import { skillSwitches } from './skillSwitches.js';

let queue: Promise<void> = Promise.resolve();

/**
 * Answers the skills page from what is on disk, one command at a time and in
 * order, so each answer has every change made before it.
 */
export function handleSkillCommand(
  command: SkillCommand,
  emit: (event: ServerEvent) => void,
): Promise<void> {
  const answer = queue.then(() => answerCommand(command, emit));
  queue = answer.catch(() => undefined);
  return answer;
}

async function answerCommand(
  command: SkillCommand,
  emit: (event: ServerEvent) => void,
): Promise<void> {
  const { requestId, cwd } = command;
  let found = await readSkills(cwd);
  if (command.type !== 'mcp.list') {
    if (command.type === 'mcp.add') {
      await shareSkill(found.skills, command.skillPath, command.copyId);
    } else {
      const { skillName, harnesses, enabled } = command;
      const skill = found.skills.find(({ name }) => name === skillName);
      const loads = found.catalog.skills.find(({ name }) => name === skillName)?.loads ?? [];
      const canSwitch = harnesses.every((kind) =>
        loads.some(({ harness, fixed }) => harness === kind && !fixed),
      );
      if (!skill || !canSwitch) throw new Error('This skill changed. Refresh and try again.');
      await skillSwitches.set(
        harnesses.flatMap((harness) => switchesOf(skill, harness)),
        enabled,
        cwd,
      );
    }
    found = await readSkills(cwd);
  }
  emit({
    type: 'mcp.catalog',
    requestId,
    ...(cwd ? { cwd } : {}),
    servers: [],
    tools: [],
    summary: { total: 0, connected: 0, connecting: 0, failed: 0 },
    skills: found.catalog,
  });
}
