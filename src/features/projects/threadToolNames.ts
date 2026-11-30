import { DROID_PROFILES, type DroidProfile } from '@droidex/protocol';
import { parseToolResultObject } from '../automations/toolNames';

/* The thread tools arrive namespaced by the harness that ran them
   (`droidex_sessions___thread_spawn`, `mcp__droidex-sessions__thread_spawn`), so
   the chat matches on the bare tool name. */

const THREAD_SERVER_PREFIXES: readonly string[] = ['droidex_sessions', 'mcp_droidex_sessions'];

export function isThreadSpawnCall(event: { kind?: string; toolName?: string }): boolean {
  if (event.kind !== 'tool_call') return false;
  return (sessionToolName(event.toolName) ?? normalized(event.toolName)) === 'thread_spawn';
}

/** The bare name of a call to the app's project and chat tools; undefined for any other tool. */
export function sessionToolName(name: string | undefined): string | undefined {
  const full = normalized(name);
  const server = THREAD_SERVER_PREFIXES.find((prefix) => full.startsWith(`${prefix}_`));
  return server ? full.slice(server.length + 1) : undefined;
}

function normalized(name: string | undefined): string {
  return (name ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

export interface SpawnedChat {
  id: string;
  title: string;
  droidProfile?: DroidProfile;
  /** A thread of the chat that started it, or an ordinary sidebar chat. */
  reportBack: boolean;
}

/** What a settled spawn started, as the tool reported it. */
export function spawnedThread(value: string | undefined): SpawnedChat | null {
  const result = value ? parseToolResultObject(value) : null;
  if (result?.ok !== true || typeof result.title !== 'string') return null;
  const droidProfile = DROID_PROFILES.find((profile) => profile === result.droidProfile);
  if (result.droidProfile !== undefined && !droidProfile) return null;
  if (result.reportBack === true && typeof result.threadId === 'string')
    return {
      id: result.threadId,
      title: result.title,
      reportBack: true,
      ...(droidProfile ? { droidProfile } : {}),
    };
  if (result.reportBack === false && typeof result.sessionId === 'string')
    return {
      id: result.sessionId,
      title: result.title,
      reportBack: false,
      ...(droidProfile ? { droidProfile } : {}),
    };
  return null;
}
