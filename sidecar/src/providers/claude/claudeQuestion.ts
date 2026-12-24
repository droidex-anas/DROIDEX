import { query } from '@anthropic-ai/claude-agent-sdk';
import { tmpdir } from 'node:os';
import { childEnv } from '../../childEnv.js';
import type { ProviderAnswer, ProviderQuestion } from '../session.js';

/** Asks once in a Claude Code that has no tools, loads no project and saves nothing. */
export async function askClaude(
  { modelId, instructions, prompt }: ProviderQuestion & { modelId: string },
  executable: string,
  signal: AbortSignal,
): Promise<ProviderAnswer> {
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
        cwd: tmpdir(),
        pathToClaudeCodeExecutable: executable,
        model: modelId,
        systemPrompt: instructions,
        maxTurns: 1,
        thinking: { type: 'disabled' },
        tools: [],
        mcpServers: {},
        strictMcpConfig: true,
        persistSession: false,
        settingSources: ['user'],
        settings: { disableAllHooks: true, promptSuggestionEnabled: false },
        env: {
          ...childEnv(),
          ENABLE_CLAUDEAI_MCP_SERVERS: 'false',
          CLAUDE_CODE_AUTO_CONNECT_IDE: '0',
          CLAUDE_CODE_IDE_SKIP_AUTO_INSTALL: '1',
        },
      },
    });
    for await (const message of messages) {
      if (message.type !== 'result') continue;
      if (message.subtype !== 'success' || message.is_error)
        throw new Error(
          message.subtype === 'success' ? message.result : 'Claude Code did not answer.',
        );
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
