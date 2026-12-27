import { git, repositoryRoot } from '../../gitWorktrees.js';
import { readIfThere, requireInertCheckout, type CheckoutFiles } from '../inertCheckout.js';

// Devin runs the hooks and MCP servers it finds in a checkout, other tools' ones
// included, and follows its permission rules and those of its skills, all before
// DROIDEX sees a step. It has no switch for that, and a Bot child can start from
// anyone's pull request.
// https://docs.devin.ai/cli/reference/configuration/read-config-from
// https://docs.devin.ai/cli/extensibility/skills/creating-skills

const ACTS_BY_ITSELF: CheckoutFiles = {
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
export function requireInertDevinCheckout(cwd: string | undefined): Promise<void> {
  return requireInertCheckout(cwd, 'Devin', ACTS_BY_ITSELF, async (folder) => {
    const files = await skillFiles(folder);
    const grants = await Promise.all(files.map((file) => grantsItself(folder, file)));
    return files.filter((_, index) => grants[index]);
  });
}
