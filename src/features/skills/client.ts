import type { ProviderKind } from '@droidex/protocol';

import { bridge } from '../../lib/bridge';

// What only the Skills page asks for, apart from `lib/commands` so it loads with Settings.

/** Every skill the harnesses can load, where `listSkills` is a composer's own harness. */
export const listEverySkill = (requestId: string, cwd?: string) => {
  bridge.send({ type: 'mcp.list', requestId, skills: true, ...(cwd ? { cwd } : {}) });
};

export const switchSkill = (
  requestId: string,
  change: { skillName: string; harnesses: ProviderKind[]; enabled: boolean },
  cwd?: string,
) => {
  bridge.send({ type: 'mcp.toggle', requestId, ...change, ...(cwd ? { cwd } : {}) });
};

/** Copies the skill in this folder to the one every harness can share. */
export const shareSkill = (
  requestId: string,
  copy: { skillPath: string; copyId: string },
  cwd?: string,
) => {
  bridge.send({ type: 'mcp.add', requestId, ...copy, ...(cwd ? { cwd } : {}) });
};
