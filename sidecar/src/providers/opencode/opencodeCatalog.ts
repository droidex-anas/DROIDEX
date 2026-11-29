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
    this.items = commands.flatMap((command) => {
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
    for (const listener of this.listeners) listener(this.items);
  }
}
