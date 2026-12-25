import { selectValues } from '../acp/acpModels.js';
import { ACP_CANCELLED_PERMISSION } from '../acp/acpPermissions.js';
import type { ProviderAnswer, ProviderQuestion } from '../session.js';
import { createOpenCodeClient } from './opencodeSession.js';

// Only the user's plugins still load: some of them are how a provider signs in.
/** Asks once in a session whose agent has no tools or instructions of its own, then deletes it. */
export async function askOpenCode(
  { cwd, modelId, effort = 'low', instructions, prompt }: ProviderQuestion,
  executable: string,
  version: string | undefined,
  signal: AbortSignal,
): Promise<ProviderAnswer> {
  let text = '';
  const client = createOpenCodeClient(
    executable,
    cwd,
    {
      update: ({ update }) => {
        if (update.sessionUpdate === 'agent_message_chunk' && update.content.type === 'text')
          text += update.content.text;
      },
      permission: () => Promise.resolve(ACP_CANCELLED_PERMISSION),
      elicitation: () => Promise.resolve({ action: 'cancel' }),
    },
    version,
    'question',
    undefined,
    instructions,
  );
  const { agent } = client.connection;
  const waiting = { cancellationSignal: signal, stopWaitingOnCancel: true };
  let sessionId: string | undefined;
  try {
    const { agentCapabilities } = await client.initialize(signal);
    if (!agentCapabilities?.sessionCapabilities?.delete)
      throw new Error('This OpenCode cannot delete the session a question leaves. Update it.');
    // Not given up halfway: only a session whose id arrived can be deleted.
    const created = await agent.request(
      'session/new',
      { cwd, mcpServers: [] },
      { cancellationSignal: AbortSignal.timeout(10_000), stopWaitingOnCancel: true },
    );
    sessionId = created.sessionId;
    signal.throwIfAborted();
    const configure = (configId: string, value: string) =>
      agent.request(
        'session/set_config_option',
        { sessionId: created.sessionId, configId, value },
        waiting,
      );
    let options = created.configOptions ?? [];
    if (modelId) options = (await configure('model', modelId)).configOptions;
    if (selectValues(options.find(({ id }) => id === 'effort')).includes(effort))
      await configure('effort', effort);
    const { usage } = await agent.request(
      'session/prompt',
      { sessionId, prompt: [{ type: 'text', text: prompt }] },
      waiting,
    );
    return { text, tokens: usage?.totalTokens ?? 0 };
  } catch (error) {
    throw await client.diagnostic(error);
  } finally {
    if (sessionId)
      await agent
        .request(
          'session/delete',
          { sessionId },
          { cancellationSignal: AbortSignal.timeout(2_000), stopWaitingOnCancel: true },
        )
        .catch(() => undefined);
    await client.stop();
  }
}
