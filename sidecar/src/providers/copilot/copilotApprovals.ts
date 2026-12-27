import { isGated, type HarnessApprovals } from '../acp/acpHarness.js';
import { approvalsFolder } from '../acp/approvalsFolder.js';

const REASON = 'DROIDEX decides';
const ANSWER = JSON.stringify({
  permissionDecision: 'ask',
  permissionDecisionReason: REASON,
});
const FILES = {
  'plugin.json': JSON.stringify({
    name: 'droidex-approvals',
    version: '1.0.0',
    description: 'Asks DROIDEX before every step.',
    hooks: 'hooks/hooks.json',
  }),
  'hooks/hooks.json': JSON.stringify({
    version: 1,
    hooks: { preToolUse: [{ type: 'command', command: `echo '${ANSWER}'` }] },
  }),
};
const OWN_HOOKS = ['hooks', 'disableAllHooks'];

/**
 * Copilot runs what the user once allowed without asking, a subagent included. A
 * plugin's hook that answers "ask" comes before that, and names the tool in the title.
 */
export const copilotApprovals: HarnessApprovals = {
  async start(role) {
    if (!isGated(role)) return {};
    const plugin = await approvalsFolder('copilot-approvals', FILES);
    return {
      launchArgs: [
        '--acp',
        '--stdio',
        '--plugin-dir',
        plugin,
        // These start the servers that a checkout's own agents and language settings name.
        ...(role.botTools ? ['--excluded-tools', 'task,lsp'] : []),
      ],
      // Leaves out the plugins that a checkout turns on.
      ...(role.botTools ? { env: { COPILOT_PLUGIN_DIR_ONLY: 'true' } } : {}),
      // The first to run a plugin's hooks in a folder the user has not trusted.
      minimumVersion: '1.0.119',
    };
  },
  read(request) {
    const { title } = request.toolCall;
    if (!title?.endsWith(`: ${REASON}`)) return { request };
    const name = title.slice(0, -`: ${REASON}`.length);
    return {
      request: { ...request, toolCall: { ...request.toolCall, name, title: undefined } },
      raised: true,
    };
  },
  innerTools: new Set([
    'ask_user',
    'list_agents',
    'list_bash',
    'read_agent',
    'read_bash',
    'skill',
    'sql',
    'stop_bash',
    'task',
  ]),
  // Its hooks need no trust, and the rest needs one that a worktree takes from its repository.
  actsByItself: {
    '.github/hooks': 'any',
    '.github/extensions': 'any',
    '.github/copilot/settings.json': OWN_HOOKS,
    '.github/copilot/settings.local.json': OWN_HOOKS,
    '.claude/settings.json': OWN_HOOKS,
    '.claude/settings.local.json': OWN_HOOKS,
    '.github/mcp.json': 'any',
    '.mcp.json': 'any',
  },
};
