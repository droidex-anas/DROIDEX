import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve, relative } from 'node:path';
import { nonEmptyEnv } from '../../droidexPaths.js';

// Claude Code files transcripts under `<config>/projects/<key>/<sessionId>.jsonl`,
// where the key replaces every non-alphanumeric character of the cwd with a
// dash. Reanchoring a chat whose worktree was deleted moves its cwd, so the
// transcript must move project directories with it or resume and fork can no
// longer find the session. The copy never overwrites: a target that already
// exists belongs to a session that genuinely ran there, and a wrong or missing
// copy degrades to the pre-fix behavior rather than destroying anything.
function projectKey(cwd: string): string {
  return cwd.replace(/[^a-zA-Z0-9]/g, '-');
}

function configDir(): string {
  return nonEmptyEnv(process.env.CLAUDE_CONFIG_DIR, join(homedir(), '.claude'));
}

export function reanchorClaudeTranscript(
  providerSessionId: string,
  fromCwd: string,
  toCwd: string,
): void {
  const projects = join(configDir(), 'projects');
  const source = join(projects, projectKey(fromCwd), `${providerSessionId}.jsonl`);
  if (!existsSync(source)) return;
  const targetDir = join(projects, projectKey(toCwd));
  const target = join(targetDir, `${providerSessionId}.jsonl`);
  if (existsSync(target)) return;
  mkdirSync(targetDir, { recursive: true });
  copyFileSync(source, target);
}

// The reanchor rebases paths underneath the checkout, so the original cwd is
// recovered by applying the same rebase in reverse.
export function originalCwdBeforeReanchor(
  reanchoredCwd: string,
  checkoutCwd: string,
  anchorCwd: string,
): string {
  return resolve(checkoutCwd, relative(anchorCwd, reanchoredCwd));
}
