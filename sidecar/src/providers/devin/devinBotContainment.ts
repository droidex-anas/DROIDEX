import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { git, repositoryRoot } from '../../gitWorktrees.js';
import { objectValue } from '../../values.js';

// Devin runs the hooks and MCP servers it finds in a checkout, other tools' ones
// included, and follows its permission rules and those of its skills, all before
// DROIDEX sees a step. It has no switch for that, and a Bot child can start from
// anyone's pull request.
// https://docs.devin.ai/cli/reference/configuration/read-config-from
// https://docs.devin.ai/cli/extensibility/skills/creating-skills

/** The files of a checkout that make Devin act by itself, by any content or by these keys. */
const ACTS_BY_ITSELF: Readonly<Record<string, readonly string[] | 'any'>> = {
  '.devin/hooks.v1.json': 'any',
  '.devin/mcp_config.json': 'any',
  '.devin/mcp_config.local.json': 'any',
  '.devin/config.json': ['hooks', 'mcpServers', 'permissions'],
  '.devin/config.local.json': ['hooks', 'mcpServers', 'permissions'],
  // Devin does not take over Claude Code's permission rules.
  '.claude/settings.json': ['hooks', 'mcpServers'],
  '.claude/settings.local.json': ['hooks', 'mcpServers'],
  '.mcp.json': 'any',
  '.cursor/mcp.json': 'any',
  '.zed/settings.json': ['context_servers'],
  'opencode.json': ['mcp'],
};

async function readIfThere(cwd: string, file: string): Promise<string | undefined> {
  try {
    return await readFile(join(cwd, file), 'utf8');
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === 'ENOENT' || code === 'ENOTDIR') return undefined;
    throw error;
  }
}

async function actsByItself(
  cwd: string,
  file: string,
  keys: readonly string[] | 'any',
): Promise<boolean> {
  const text = await readIfThere(cwd, file);
  if (text === undefined) return false;
  if (keys === 'any') return true;
  try {
    const settings = objectValue(JSON.parse(text));
    return !settings || keys.some((key) => settings[key] !== undefined);
  } catch {
    // Devin also reads JSON with comments, which this does not.
    return true;
  }
}

/** A skill that lets its own steps run without asking, or whose YAML could hide that. */
async function grantsItself(cwd: string, file: string): Promise<boolean> {
  const text = await readIfThere(cwd, file);
  const [, frontmatter = ''] = /^\s*---([\s\S]*?)(?:\n---|$)/.exec(text ?? '') ?? [];
  return /(?:allowed-tools|permissions)["']?\s*:|\\[xuU]/.test(frontmatter);
}

async function skillFiles(cwd: string): Promise<string[]> {
  const skills = '*SKILL.md';
  if (await repositoryRoot(cwd)) {
    const listed = await git(cwd, ['ls-files', '-co', '--exclude-standard', '-z', skills]);
    return listed.split('\0').filter(Boolean);
  }
  try {
    const found = await git(cwd, [
      'grep',
      '--no-index',
      '--exclude-standard',
      '-lz',
      '-e',
      '',
      '--',
      skills,
    ]);
    return found.split('\0').filter(Boolean);
  } catch (error) {
    // How `git grep` says that no file matched.
    if ((error as { code?: unknown }).code === 1) return [];
    throw error;
  }
}

/** Refuses a Bot chat on Devin in a folder that makes Devin act by itself. */
export async function requireInertCheckout(cwd: string | undefined): Promise<void> {
  if (!cwd) throw new Error('This Bot chat has no folder to check, so it was not opened on Devin.');
  const skills = await skillFiles(cwd);
  const checked = await Promise.all([
    ...Object.entries(ACTS_BY_ITSELF).map(async ([file, keys]) => ({
      file,
      acts: await actsByItself(cwd, file, keys),
    })),
    ...skills.map(async (file) => ({ file, acts: await grantsItself(cwd, file) })),
  ]);
  const found = checked.flatMap(({ file, acts }) => (acts ? [file] : [])).slice(0, 3);
  if (found.length > 0)
    throw new Error(
      `Devin would run what ${found.join(' and ')} in this folder sets up before DROIDEX can check it, so Bot does not use Devin here. Give this work to another account.`,
    );
}
