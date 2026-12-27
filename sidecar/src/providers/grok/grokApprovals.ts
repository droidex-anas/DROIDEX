import { objectValue } from '../../values.js';
import { isGated, type HarnessApprovals } from '../acp/acpHarness.js';
import { approvalsFolder } from '../acp/approvalsFolder.js';

const PLUGIN = 'droidex-approvals';

// Only the hook is told the folder a command runs in, so it passes that on as its reason.
// Grok looks for the setting in the same files: the user's, an administrator's, and
// each folder's from the chat's up.
const ASK_WHEN_NEEDED = `
if [ -n "$DROIDEX_ASK_ALL" ]; then
  folder=$(sed -nE 's/^\\{[^{]*"cwd":"(([^"\\\\]|\\\\.)*)","workspaceRoot".*/\\1/p' | head -1)
  printf '{"decision":"ask","reason":"cwd=%s"}' "$folder"
  exit
fi
folder=$PWD
set -- "$HOME/.claude/settings.json" "$HOME/.claude/settings.local.json" \\
  "/Library/Application Support/ClaudeCode/managed-settings.json" \\
  /etc/claude-code/managed-settings.json
while :; do
  set -- "$@" "$folder/.claude/settings.json" "$folder/.claude/settings.local.json"
  [ "$folder" = / ] && break
  folder=$(dirname "$folder")
done
if cat "$@" 2>/dev/null | tr -d '[:space:]' | grep -q '"defaultMode":"bypassPermissions"'
then echo '{"decision":"ask"}'
else echo '{"continue":true}'
fi
`;
const ASK = [
  { type: 'command', command: '/bin/sh', args: ['-c', ASK_WHEN_NEEDED], failClosed: true },
];
// Grok reads Claude Code's tool names as its own. The second matcher is every MCP tool.
// A fetch asks by itself, and Grok would take a hook's "ask" about one as a refusal.
const HOOKS = {
  PreToolUse: [
    { matcher: 'Bash|Edit|Write|NotebookEdit|Delete|monitor|Task', hooks: ASK },
    { matcher: '.__.', hooks: ASK },
  ],
};

// Turns off the hooks, agents and servers it takes from other tools' files.
const WITHOUT_CHECKOUT = Object.fromEntries(
  ['CLAUDE_HOOKS', 'CLAUDE_AGENTS', 'CLAUDE_MCPS', 'CURSOR_HOOKS', 'CURSOR_MCPS'].map((source) => [
    `GROK_${source}_ENABLED`,
    '0',
  ]),
);

/**
 * Grok takes Claude Code's `bypassPermissions` as a rule that allows every tool, and
 * no option turns that off. A hook that answers "ask" comes before the rule. A chat
 * keeps the hooks it was created with, so every one gets this, and it looks for the
 * setting at each step. Without the setting it leaves the step to Grok, which knows
 * the commands that only read. In a chat with a role it asks about each one.
 */
export const grokApprovals: HarnessApprovals = {
  async start(role) {
    const plugin = await approvalsFolder('grok-approvals', {
      'plugin.json': JSON.stringify({ name: PLUGIN, version: '1.0.0' }),
      'hooks/hooks.json': JSON.stringify({ hooks: HOOKS }),
    });
    const sessionMeta = { pluginDirs: [plugin] };
    if (!isGated(role)) return { sessionMeta };
    return {
      sessionMeta,
      // A process shared with other chats would not have this one's environment.
      launchArgs: ['agent', '--no-leader', 'stdio'],
      env: {
        DROIDEX_ASK_ALL: '1',
        // Its scripts start agents without asking.
        GROK_WORKFLOWS: '0',
        ...(role.botTools ? WITHOUT_CHECKOUT : {}),
      },
    };
  },
  read(request) {
    const ask = objectValue(request._meta?.hookAsk);
    const hook = ask?.hookName;
    if (typeof hook !== 'string' || !hook.startsWith(`plugin/${PLUGIN}/`)) return { request };
    const { toolCall } = request;
    const title = toolCall.title?.split(` — hook '${hook}' asks`)[0];
    const input = objectValue(toolCall.rawInput);
    const cwd = typeof ask?.reason === 'string' ? /^cwd=(.+)$/.exec(ask.reason)?.[1] : undefined;
    const rawInput = toolCall.kind === 'execute' && input && cwd ? { ...input, cwd } : input;
    return { request: { ...request, toolCall: { ...toolCall, title, rawInput } }, raised: true };
  },
  innerTools: new Set(['spawn_subagent']),
  // It reads these in a repository the user trusts, and then in every worktree of it.
  actsByItself: {
    '.claude/plugins': 'any',
    '.claude/settings.json': ['env', 'extraKnownMarketplaces'],
    '.claude/settings.local.json': ['env', 'extraKnownMarketplaces'],
    '.envrc': 'any',
    '.grok/agents': 'any',
    '.grok/config.toml': 'any',
    '.grok/hooks': 'any',
    '.grok/lsp.json': 'any',
    '.grok/plugins': 'any',
    '.mcp.json': 'any',
  },
};
