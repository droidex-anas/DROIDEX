import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { PROVIDER_KINDS, type McpSwitchTarget, type ProviderKind } from '@droidex/protocol';
import type { SdkMcpServer } from '@factory/droid-sdk/node';
import { z } from 'zod';

import { droidexUserDataDir } from './droidexPaths.js';
import { isPathInside } from './usage/isPathInside.js';
import { writeFileAtomically } from './projects/atomicWrite.js';

/** A server switched off in one harness's DROIDEX chats. */
export interface SwitchedOffServer extends McpSwitchTarget {
  newChatsOnly?: boolean;
}

interface OpenChats {
  /** The servers DROIDEX itself gives an ordinary chat, and what it says of them. */
  ownServers(
    cwd: string | undefined,
  ): Promise<{ inAppServers?: SdkMcpServer[]; guidance?: string }>;
  /** How many open chats run with servers that were switched since they opened. */
  behind(): { chatsBehind: number; chatsPendingRestart: number };
  /** Has those chats reopen, with their history, on their next message. */
  restartBehind(): void;
}

const storeSchema = z.object({
  off: z.array(
    z.object({
      owner: z.enum(['droidex', 'connector', 'shared', ...PROVIDER_KINDS]),
      project: z.string().optional(),
      harness: z.enum(PROVIDER_KINDS),
      name: z.string().min(1),
      plugin: z.string().optional(),
    }),
  ),
});

const sameTarget = (a: McpSwitchTarget, b: McpSwitchTarget) =>
  a.owner === b.owner &&
  a.project === b.project &&
  a.harness === b.harness &&
  a.name === b.name &&
  a.plugin === b.plugin;

/**
 * Which MCP servers DROIDEX's chats go without. Everything is on until it is
 * switched off here, and each harness is told per chat: its own settings are
 * never written.
 */
class McpSwitches {
  private entries?: SwitchedOffServer[];
  private writes: Promise<void> = Promise.resolve();
  private readonly changes = new Map<ProviderKind, Map<string | undefined, number>>();
  private readonly watchers = new Set<() => void>();
  /** What the settings page needs of the running chats, once their lifecycle is up. */
  chats?: OpenChats;

  /** Only native overrides go to a harness. Shared and built-in servers are supplied separately. */
  offFor(
    harness: ProviderKind,
    current?: () => { name: string; project?: string; plugin?: string }[],
  ): readonly SwitchedOffServer[] {
    const off = this.load().filter((entry) => entry.harness === harness && entry.owner === harness);
    if (!off.length || !current) return off;
    const servers = current();
    return off.filter((entry) =>
      servers.some((server) => sameTarget(entry, { ...server, owner: harness, harness })),
    );
  }

  sharedOff(harness: ProviderKind): readonly SwitchedOffServer[] {
    return this.load().filter((entry) => entry.harness === harness && entry.owner === 'shared');
  }

  isOff(target: McpSwitchTarget): boolean {
    return this.load().some((entry) => sameTarget(entry, target));
  }

  /** Calls `stop` once this server is off, which may be at once. Returns how to stop watching. */
  whenOff(target: McpSwitchTarget, stop: () => void): () => void {
    const check = () => {
      if (this.isOff(target)) stop();
    };
    this.watchers.add(check);
    check();
    return () => {
      this.watchers.delete(check);
    };
  }

  async set(targets: readonly SwitchedOffServer[], enabled: boolean): Promise<void> {
    const changed = targets.filter((target) => this.isOff(target) === enabled);
    if (!changed.length) return;
    const rest = this.load().filter(
      (entry) => !changed.some((target) => sameTarget(entry, target)),
    );
    const next = enabled ? rest : [...rest, ...changed];
    this.entries = next;
    for (const check of this.watchers) check();
    this.noteChanged(changed);
    const write = this.writes.then(() =>
      writeFileAtomically(storePath(), JSON.stringify({ off: next }, null, 2)),
    );
    this.writes = write.catch(() => undefined);
    await write;
  }

  /** The open chats of these harnesses were given other servers than a new one is. */
  noteChanged(changed: readonly Pick<SwitchedOffServer, 'harness' | 'project' | 'newChatsOnly'>[]) {
    for (const { harness, project, newChatsOnly } of changed) {
      if (newChatsOnly) continue;
      const revisions = this.changes.get(harness) ?? new Map<string | undefined, number>();
      revisions.set(project, (revisions.get(project) ?? 0) + 1);
      this.changes.set(harness, revisions);
    }
  }

  /** A chat inherits global switches and those in its working directory and ancestors. */
  changesTo(harness: ProviderKind, cwd: string | undefined): number {
    const folder = cwd && resolve(cwd);
    let count = 0;
    for (const [project, revision] of this.changes.get(harness) ?? []) {
      if (project === undefined || project === folder || (folder && isPathInside(project, folder)))
        count += revision;
    }
    return count;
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
