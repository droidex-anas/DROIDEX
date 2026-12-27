import { join } from 'node:path';
import { droidexUserDataDir } from '../../droidexPaths.js';
import { writeFileAtomically } from '../../projects/atomicWrite.js';
import { objectValue } from '../../values.js';
import type { HarnessApprovals } from '../acp/acpHarness.js';

const PLUGIN = 'droidex-approvals';

// Grok looks for the setting in the same files: the user's, an administrator's, and
// each folder's from the chat's up.
const ASK_IF_BYPASSED = `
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
  { type: 'command', command: '/bin/sh', args: ['-c', ASK_IF_BYPASSED], failClosed: true },
];
// Grok reads Claude Code's tool names as its own. The second matcher is every MCP tool.
const HOOKS = {
  PreToolUse: [
    { matcher: 'Bash|Edit|Write|NotebookEdit|Delete|Fetch|monitor', hooks: ASK },
    { matcher: '.__.', hooks: ASK },
  ],
};

/**
 * Grok takes Claude Code's `bypassPermissions` as a rule that allows every tool, and
 * no option turns that off. A hook that answers "ask" comes before the rule. A chat
 * keeps the hooks it was created with, so every one gets this, and it looks for the
 * setting at each step. Without the setting it leaves the step to Grok, which knows
 * the commands that only read.
 */
export const grokApprovals: HarnessApprovals = {
  sessionMeta: async () => {
    const plugin = join(droidexUserDataDir(), 'grok-approvals');
    await writeFileAtomically(
      join(plugin, 'plugin.json'),
      JSON.stringify({ name: PLUGIN, version: '1.0.0' }),
    );
    await writeFileAtomically(
      join(plugin, 'hooks', 'hooks.json'),
      JSON.stringify({ hooks: HOOKS }),
    );
    return { pluginDirs: [plugin] };
  },
  raised: (request) => {
    const hook = objectValue(request._meta?.hookAsk)?.hookName;
    if (typeof hook !== 'string' || !hook.startsWith(`plugin/${PLUGIN}/`)) return undefined;
    const title = request.toolCall.title?.replace(` — hook '${hook}' asks for confirmation`, '');
    return { ...request, toolCall: { ...request.toolCall, title } };
  },
};
