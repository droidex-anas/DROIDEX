import type { AvailableCommand } from '@agentclientprotocol/sdk/unstable';
import type { SkillInfo } from '@droidex/protocol';
import type { AcpProviderKind } from './acpForkSeed.js';

export interface AcpCatalogOptions {
  provider: AcpProviderKind;
  clientOwnedCommands: ReadonlySet<string>;
  isSkill?: (command: AvailableCommand) => boolean;
  deduplicate?: boolean;
}

export class AcpCatalog {
  private items: SkillInfo[] = [];
  private readonly listeners = new Set<(items: SkillInfo[]) => void>();

  constructor(private readonly options: AcpCatalogOptions) {}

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
    const items = this.mapItems(commands);
    if (this.options.deduplicate && sameItems(this.items, items)) return;
    this.items = items;
    for (const listener of this.listeners) listener(items);
  }

  private mapItems(commands: readonly AvailableCommand[]): SkillInfo[] {
    const { provider, clientOwnedCommands, isSkill } = this.options;
    return commands.flatMap((command) => {
      const name = command.name.trim();
      if (!name) return [];
      const skill = isSkill?.(command) ?? false;
      if (!skill && clientOwnedCommands.has(name.toLowerCase())) return [];
      return [
        {
          provider,
          kind: skill ? ('skill' as const) : ('command' as const),
          name,
          description: command.description,
          scope: skill ? 'user' : 'system',
          ...(command.input?.hint ? { argumentHint: command.input.hint } : {}),
          execution: 'harness' as const,
          location: skill ? ('personal' as const) : ('builtin' as const),
          filePath: `${provider}://${skill ? 'skill' : 'command'}/${name}`,
          enabled: true,
          userInvocable: true,
        },
      ];
    });
  }
}

function sameItems(left: readonly SkillInfo[], right: readonly SkillInfo[]): boolean {
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    const item = left[index];
    const other = right[index];
    if (
      other.kind !== item.kind ||
      other.name !== item.name ||
      other.description !== item.description ||
      other.argumentHint !== item.argumentHint
    )
      return false;
  }
  return true;
}
