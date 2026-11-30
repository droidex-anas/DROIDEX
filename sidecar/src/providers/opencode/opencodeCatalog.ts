import type { AvailableCommand } from '@agentclientprotocol/sdk/unstable';
import type { SkillInfo } from '@droidex/protocol';
import { OPENCODE_KIND } from './opencodeKind.js';

// DROIDEX owns the mode control; compact remains available because it is a real session action.
const CLIENT_OWNED_COMMANDS = new Set(['build', 'plan']);

export class OpenCodeCatalog {
  private items: SkillInfo[] = [];
  private readonly listeners = new Set<(items: SkillInfo[]) => void>();

  catalogItems(): Promise<SkillInfo[]> {
    return Promise.resolve(this.items);
  }

  onCatalogUpdated(listener: (items: SkillInfo[]) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  update(commands: readonly AvailableCommand[]): void {
    const items = openCodeCatalogItems(commands);
    if (sameItems(this.items, items)) return;
    this.items = items;
    for (const listener of this.listeners) listener(items);
  }
}

// OpenCode does not publish category metadata today. ACP reserves `_meta` for
// extension data, so unknown metadata must not reclassify these as skills.
function openCodeCatalogItems(commands: readonly AvailableCommand[]): SkillInfo[] {
  return commands.flatMap((command) => {
    const name = command.name.trim();
    if (!name || CLIENT_OWNED_COMMANDS.has(name.toLowerCase())) return [];
    return [
      {
        provider: OPENCODE_KIND,
        kind: 'command' as const,
        name,
        description: command.description,
        scope: 'system',
        ...(command.input?.hint ? { argumentHint: command.input.hint } : {}),
        execution: 'harness' as const,
        location: 'builtin' as const,
        filePath: `opencode://command/${name}`,
        enabled: true,
        userInvocable: true,
      },
    ];
  });
}

function sameItems(left: readonly SkillInfo[], right: readonly SkillInfo[]): boolean {
  if (left.length !== right.length) return false;
  const rightItems = right.values();
  for (const item of left) {
    const other = rightItems.next().value;
    if (!other) return false;
    if (
      other.name !== item.name ||
      other.description !== item.description ||
      other.argumentHint !== item.argumentHint
    )
      return false;
  }
  return true;
}
