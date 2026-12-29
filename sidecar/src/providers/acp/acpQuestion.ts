import { ACP_CANCELLED_PERMISSION } from './acpPermissions.js';
import { selectValues } from './acpModels.js';
import {
  acceptHarness,
  createHarnessClient,
  explainFailedStart,
  harnessError,
  HarnessUnsupportedError,
  startedWith,
  type AcpHarness,
  type HarnessStart,
} from './acpHarness.js';
import { errMsg } from '../../errors.js';
import type { ProviderAnswer, ProviderQuestion } from '../session.js';

/** How a harness is asked something outside a chat, for one that can start without its tools. */
export interface HarnessQuestions {
  /** What it starts with. `folder` is the question's own, and is deleted afterwards. */
  start(folder: string, instructions: string): Promise<HarnessStart>;
  /** For one that follows them only as part of the message. */
  instructionsInPrompt?: true;
  /** The first version seen to leave its tools out. */
  minimumVersion: string;
  /** Deletes what it keeps of the session outside the question's folder, once it has stopped. */
  forget?(executable: string, sessionId: string): Promise<void>;
}

/** Asks once in a session without tools, then deletes it. `cwd` must be the question's own folder. */
export async function askAcpHarness(
  harness: AcpHarness,
  questions: HarnessQuestions,
  { cwd, modelId, effort = 'low', instructions, prompt }: ProviderQuestion,
  signal: AbortSignal,
): Promise<ProviderAnswer> {
  const asked = startedWith(harness, {
    ...(await questions.start(cwd, instructions)),
    minimumVersion: questions.minimumVersion,
  });
  const { definition, runtime, executable } = asked;
  signal.throwIfAborted();
  let text = '';
  let isAsked = false;
  const client = createHarnessClient(
    asked,
    { cwd, effort },
    {
      update: ({ update }) => {
        // A harness can greet a new session with a notice of its own.
        if (!isAsked || update.sessionUpdate !== 'agent_message_chunk') return;
        if (update.content.type === 'text') text += update.content.text;
      },
      permission: () => Promise.resolve(ACP_CANCELLED_PERMISSION),
      leavePlan: () => Promise.resolve({ outcome: 'cancelled' }),
      elicitation: () => Promise.resolve({ action: 'cancel' }),
    },
  );
  const { agent } = client.connection;
  const waiting = { cancellationSignal: signal, stopWaitingOnCancel: true };
  let sessionId: string | undefined;
  try {
    const initialized = await client.initialize(signal).catch(async (error: unknown) => {
      signal.throwIfAborted();
      throw await explainFailedStart(asked, await client.diagnostic(error));
    });
    await acceptHarness(asked, client, initialized, signal);
    signal.throwIfAborted();
    // Not given up halfway: only a session whose id arrived can be deleted.
    const created = await agent.request(
      'session/new',
      { cwd, mcpServers: [], ...(runtime.sessionMeta && { _meta: { ...runtime.sessionMeta } }) },
      { cancellationSignal: AbortSignal.timeout(20_000), stopWaitingOnCancel: true },
    );
    sessionId = created.sessionId;
    signal.throwIfAborted();
    let options = created.configOptions ?? [];
    const choose = async (category: string, value: string) => {
      const option = options.find((offered) => offered.category === category);
      if (!option || option.currentValue === value) return;
      ({ configOptions: options } = await agent.request(
        'session/set_config_option',
        { sessionId: created.sessionId, configId: option.id, value },
        waiting,
      ));
    };
    if (modelId) await choose('model', modelId);
    const efforts = options.find(({ category }) => category === 'thought_level');
    if (selectValues(efforts).includes(effort)) await choose('thought_level', effort);
    isAsked = true;
    const { stopReason, usage } = await agent.request(
      'session/prompt',
      {
        sessionId,
        prompt: [
          {
            type: 'text',
            text: questions.instructionsInPrompt ? `${instructions}\n\n${prompt}` : prompt,
          },
        ],
      },
      waiting,
    );
    if (stopReason !== 'end_turn') throw new Error(`${definition.name} did not answer.`);
    return { text, tokens: usage?.totalTokens ?? 0 };
  } catch (error) {
    if (error instanceof HarnessUnsupportedError) throw error;
    throw harnessError(definition, await client.diagnostic(error));
  } finally {
    await client.stop();
    if (sessionId)
      await questions.forget?.(executable, sessionId).catch((error: unknown) => {
        console.error(`Could not delete a question from ${definition.name}: ${errMsg(error)}`);
      });
  }
}
