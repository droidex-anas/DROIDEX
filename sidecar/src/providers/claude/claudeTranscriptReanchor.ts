import { randomUUID } from 'node:crypto';
import { copyFileSync, existsSync, linkSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import type { SessionSummary } from '@droidex/protocol';
import { nonEmptyEnv } from '../../droidexPaths.js';

// Claude Code files transcripts under `<config>/projects/<key>/<sessionId>.jsonl`.
// Reanchoring a chat whose worktree was deleted moves its cwd, so the
// transcript must move project directories with it or resume and fork can no
// longer find the session. The copy never overwrites: a target that already
// exists belongs to a session that genuinely ran there.
const MAX_PROJECT_KEY_LENGTH = 200;

// The key Claude Code's CLI and SDK derive from a cwd: every non-alphanumeric
// character becomes a dash, and a long key is cut and suffixed with a hash of
// the full path.
function projectKey(cwd: string): string {
  const key = cwd.replace(/[^a-zA-Z0-9]/g, '-');
  if (key.length <= MAX_PROJECT_KEY_LENGTH) return key;
  return `${key.slice(0, MAX_PROJECT_KEY_LENGTH)}-${Math.abs(pathHash(cwd)).toString(36)}`;
}

function pathHash(value: string): number {
  let hash = 0;
  for (let index = 0; index < value.length; index += 1) {
    hash = ((hash << 5) - hash + value.charCodeAt(index)) | 0;
  }
  return hash;
}

function configDir(): string {
  return nonEmptyEnv(process.env.CLAUDE_CONFIG_DIR, join(homedir(), '.claude'));
}

/** Whether Claude Code saved this conversation, in whichever directory it ran. */
export function hasClaudeTranscript(providerSessionId: string): boolean {
  const projects = join(configDir(), 'projects');
  return (
    existsSync(projects) &&
    readdirSync(projects).some((key) =>
      existsSync(join(projects, key, `${providerSessionId}.jsonl`)),
    )
  );
}

function copyTranscript(providerSessionId: string, fromCwd: string, toCwd: string): void {
  const projects = join(configDir(), 'projects');
  const source = join(projects, projectKey(fromCwd), `${providerSessionId}.jsonl`);
  if (!existsSync(source)) return;
  const targetDir = join(projects, projectKey(toCwd));
  const target = join(targetDir, `${providerSessionId}.jsonl`);
  if (existsSync(target)) return;
  mkdirSync(targetDir, { recursive: true });
  // Published by hard link so a crash mid-copy never leaves a partial target
  // that later recovery would mistake for a finished one.
  const staged = `${target}.${randomUUID()}.tmp`;
  try {
    copyFileSync(source, staged);
    linkSync(staged, target);
  } catch (error) {
    // Linking refuses an existing target: a transcript that appeared meanwhile is kept.
    if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) throw error;
  } finally {
    rmSync(staged, { force: true });
  }
}

// Takes chats already reanchored from `checkout` into `anchor` and copies each
// Claude transcript from the project directory of its former cwd. Throws when
// a copy fails, so the caller keeps its removal intent and retries; repeating
// is harmless whether or not the chats had already moved.
export function relocateClaudeTranscripts(
  summaries: readonly SessionSummary[],
  checkout: string,
  anchor: string,
): void {
  for (const summary of summaries) {
    if (summary.provider !== 'claude' || !summary.providerSessionId) continue;
    const formerCwd = resolve(checkout, relative(anchor, summary.cwd));
    copyTranscript(summary.providerSessionId, formerCwd, summary.cwd);
  }
}
