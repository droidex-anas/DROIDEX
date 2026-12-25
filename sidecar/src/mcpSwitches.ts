import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PROVIDER_KINDS, type McpSwitchTarget, type ProviderKind } from '@droidex/protocol';
import type { SdkMcpServer } from '@factory/droid-sdk/node';
import { z } from 'zod';

import { droidexUserDataDir } from './droidexPaths.js';
import { writeFileAtomically } from './projects/atomicWrite.js';

/** A server switched off in one harness's DROIDEX chats. */
export interface SwitchedOffServer extends McpSwitchTarget {
  /**
   * The address without its query, for a harness that hides a second server at
   * the same address: with only the first turned off by name, it would load the other.
   */
  url?: string;
}

interface OpenChats {
  /** The servers DROIDEX itself gives an ordinary chat, and what it says of them. */
  ownServers(
    cwd: string | undefined,
  ): Promise<{ inAppServers?: SdkMcpServer[]; guidance?: string }>;
  /** How many open chats run with servers that were switched since they opened. */
  behind(): number;
  /** Has those chats reopen, with their history, on their next message. */
  restartBehind(): void;
}

const storeSchema = z.object({
  off: z.array(
    z.object({
      harness: z.enum(PROVIDER_KINDS),
      name: z.string().min(1),
      plugin: z.string().optional(),
      url: z.string().optional(),
    }),
  ),
});

/** Every server of DROIDEX's own is named this way. */
const OWN_PREFIX = 'droidex-';

const isSame = (a: McpSwitchTarget, b: McpSwitchTarget) =>
  a.harness === b.harness && a.name === b.name && a.plugin === b.plugin;

/**
 * Which MCP servers DROIDEX's chats go without. Everything is on until it is
 * switched off here, and each harness is told per chat: its own settings are
 * never written.
 */
class McpSwitches {
  private entries?: SwitchedOffServer[];
  private writes: Promise<void> = Promise.resolve();
  private readonly changes = new Map<ProviderKind, number>();
  /** What the settings page needs of the running chats, once their lifecycle is up. */
  chats?: OpenChats;

  /**
   * The servers a harness must be told to leave out. DROIDEX hands over its own
   * itself, so those are not named: a Canvas chat keeps Canvas while it is off.
   */
  offFor(harness: ProviderKind): readonly SwitchedOffServer[] {
    return this.load().filter(
      (entry) => entry.harness === harness && !entry.name.startsWith(OWN_PREFIX),
    );
  }

  isOff(target: McpSwitchTarget): boolean {
    return this.load().some((entry) => isSame(entry, target));
  }

  async set(targets: readonly SwitchedOffServer[], enabled: boolean): Promise<void> {
    const rest = this.load().filter((entry) => !targets.some((target) => isSame(entry, target)));
    const next = enabled ? rest : [...rest, ...targets];
    this.entries = next;
    for (const harness of new Set(targets.map((target) => target.harness)))
      this.changes.set(harness, this.changesTo(harness) + 1);
    const write = this.writes.then(() =>
      writeFileAtomically(storePath(), JSON.stringify({ off: next }, null, 2)),
    );
    this.writes = write.catch(() => undefined);
    await write;
  }

  /** Counts the changes to a harness, so a chat can tell it opened before the last one. */
  changesTo(harness: ProviderKind): number {
    return this.changes.get(harness) ?? 0;
  }

  private load(): SwitchedOffServer[] {
    if (this.entries) return this.entries;
    let entries: SwitchedOffServer[] = [];
    try {
      entries = storeSchema.parse(JSON.parse(readFileSync(storePath(), 'utf8'))).off;
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT'))
        console.warn('Could not read which MCP servers are off; all of them are on:', error);
    }
    this.entries = entries;
    return entries;
  }
}

function storePath(): string {
  return join(droidexUserDataDir(), 'mcp-switches.json');
}

export const mcpSwitches = new McpSwitches();
