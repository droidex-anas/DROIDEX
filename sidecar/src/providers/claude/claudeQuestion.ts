import { query } from '@anthropic-ai/claude-agent-sdk';
import { childEnv } from '../../childEnv.js';
import type { ProviderAnswer, ProviderQuestion } from '../session.js';
import { claudeEffort } from './claudeOptions.js';
import { usageRefusal } from './claudeRateLimits.js';

/** Asks once in a Claude Code that has no tools, reads no CLAUDE.md and saves nothing. */
export async function askClaude(
  { cwd, modelId, effort, instructions, prompt }: ProviderQuestion & { modelId: string },
  executable: string,
  signal: AbortSignal,
): Promise<ProviderAnswer> {
  const level = claudeEffort(effort);
  const abort = new AbortController();
  const stop = () => {
    abort.abort();
  };
  signal.addEventListener('abort', stop);
  try {
    signal.throwIfAborted();
    const messages = query({
      prompt,
      options: {
        abortController: abort,
        cwd,
        pathToClaudeCodeExecutable: executable,
        model: modelId,
        systemPrompt: instructions,
        maxTurns: 1,
        ...(level ? { effort: level } : { thinking: { type: 'disabled' } }),
        tools: [],
        mcpServers: {},
        strictMcpConfig: true,
        persistSession: false,
        // As in a chat there: a project can name its own gateway.
        settingSources: ['user', 'project', 'local'],
        settings: { disableAllHooks: true, promptSuggestionEnabled: false },
        env: {
          ...childEnv(),
          CLAUDE_CODE_DISABLE_CLAUDE_MDS: '1',
          ENABLE_CLAUDEAI_MCP_SERVERS: 'false',
          CLAUDE_CODE_AUTO_CONNECT_IDE: '0',
          CLAUDE_CODE_IDE_SKIP_AUTO_INSTALL: '1',
        },
      },
    });
    for await (const message of messages) {
      if (message.type !== 'result') continue;
      if (message.subtype !== 'success' || message.is_error)
        throw failureOf(message.subtype === 'success' ? message.result : undefined);
      const { usage } = message;
      return {
        text: message.result,
        tokens:
          usage.input_tokens +
          usage.cache_creation_input_tokens +
          usage.cache_read_input_tokens +
          usage.output_tokens,
      };
    }
    throw new Error('Claude Code did not answer.');
  } finally {
    signal.removeEventListener('abort', stop);
    abort.abort();
  }
}

function failureOf(said = 'Claude Code did not answer.'): Error {
  return usageRefusal(said, undefined) ?? new Error(said);
}
