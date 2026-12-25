import { readdir, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { factoryReasoningEffort, type FactoryRuntime } from '../../DroidRuntime.js';
import { mergeModelCatalog } from '../../modelCatalog.js';
import { extractNotification } from '../../normalize.js';
import type { ProviderAnswer, ProviderQuestion } from '../session.js';
import { UsageLimitError } from '../usageLimit.js';
import { droidSessionNotice } from './droidErrors.js';

const SETTINGS = { hooks: { hooksDisabled: true }, cloudSessionSync: false };
const LIGHT_EFFORTS = ['none', 'off', 'minimal', 'low'] as const;

/** Asks once in a Droid session without tools or hooks. `cwd` must be the question's own folder. */
export async function askDroid(
  runtime: FactoryRuntime,
  { cwd, modelId, effort, instructions, prompt }: ProviderQuestion,
  signal: AbortSignal,
): Promise<ProviderAnswer> {
  const settingsPath = join(cwd, 'settings.json');
  await writeFile(settingsPath, JSON.stringify(SETTINGS));
  signal.throwIfAborted();
  const session = await runtime.createSession({
    cwd,
    interactionMode: 'auto',
    autonomyLevel: 'off',
    modelId,
    question: { instructions, settingsPath },
  });
  // Droid can say that a limit refused the turn only here, and end it as answered.
  let refusal: UsageLimitError | undefined;
  const stopNotes = session.onNotification((note) => {
    const notice = droidSessionNotice(extractNotification(note));
    if (notice?.kind === 'usage_limit') refusal = new UsageLimitError(notice.detail);
  });
  try {
    // A session with a name is not sent to a model to be named.
    await session.renameSession({ title: 'Question' });
    const { availableModels, settings } = session.initResult;
    const model = mergeModelCatalog([...(availableModels ?? [])]).find(
      ({ id }) => id === settings.modelId,
    );
    const wanted = effort ? [effort, ...LIGHT_EFFORTS] : LIGHT_EFFORTS;
    const reasoningEffort = wanted.find((level) =>
      model?.supportedReasoningEfforts?.includes(level),
    );
    if (reasoningEffort)
      await session.updateSettings({ reasoningEffort: factoryReasoningEffort(reasoningEffort) });
    let text = '';
    for await (const event of runtime.streamTurn(session, prompt, {
      includePartialMessages: true,
      abortSignal: signal,
    })) {
      if (event.type === 'assistant_text_delta') text += event.text;
      if (event.type === 'error') throw refusal ?? new Error(event.message);
      if (event.type !== 'result') continue;
      if (refusal) throw refusal;
      const used = event.tokenUsage;
      return {
        text,
        tokens: used
          ? used.inputTokens + used.outputTokens + used.cacheReadTokens + used.cacheCreationTokens
          : 0,
      };
    }
    signal.throwIfAborted();
    throw new Error('Droid did not answer.');
  } finally {
    stopNotes();
    // oxlint-disable-next-line typescript/no-misused-promises -- finally waits for the promise
    await session.close().finally(() => forgetSessionsIn(cwd));
  }
}

// Droid keeps a folder's sessions in one named after its path, and deletes none itself.
async function forgetSessionsIn(cwd: string): Promise<void> {
  const sessions = join(homedir(), '.factory', 'sessions');
  for (const name of await readdir(sessions))
    if (name.endsWith(basename(cwd))) await rm(join(sessions, name), { recursive: true });
}
