import type { ProviderAnswer, ProviderQuestion } from '../session.js';
import { effectiveConfig, outsideServersOff, type AppServerClient } from './appServer.js';
import { listModels } from './codexModels.js';

// Codex describes its tools, skills and plugins to the model on every request.
// A question needs none of them, and without them it costs about a third. The
// user's hooks and notifier are for their chats, and would be handed the question.
const BARE = {
  web_search: 'disabled',
  project_doc_max_bytes: 0,
  'skills.include_instructions': false,
  notify: [],
  ...Object.fromEntries(
    [
      'apps',
      'plugins',
      'browser_use',
      'in_app_browser',
      'computer_use',
      'image_generation',
      'goals',
      'multi_agent',
      'shell_tool',
      'unified_exec',
      'code_mode_host',
      'hooks',
    ].map((feature) => [`features.${feature}`, false]),
  ),
};

// Luna is Codex's small model, whichever version is out.
async function smallModel(client: AppServerClient): Promise<string> {
  const lunas = (await listModels(client, undefined)).filter(({ id }) => /\bluna\b/.test(id));
  const newest = lunas
    .sort((left, right) => left.id.localeCompare(right.id, 'en', { numeric: true }))
    .at(-1);
  if (!newest) throw new Error('Codex lists no small model.');
  return newest.id;
}

interface TurnCompleted {
  turn: { status: string; error?: { message?: string } | null };
}

/** Asks once in a thread that Codex does not save. The client is initialized and the caller's to close. */
export async function askCodex(
  client: AppServerClient,
  { cwd, modelId, effort = 'low', instructions, prompt }: ProviderQuestion,
): Promise<ProviderAnswer> {
  let text = '';
  let tokens = 0;
  client.onNotification('item/completed', (params) => {
    const { item } = params as { item: { type: string; text?: string } };
    if (item.type === 'agentMessage') text = item.text ?? '';
  });
  client.onNotification('thread/tokenUsage/updated', (params) => {
    tokens = (params as { tokenUsage: { total: { totalTokens: number } } }).tokenUsage.total
      .totalTokens;
  });
  const completed = new Promise<TurnCompleted['turn']>((resolve, reject) => {
    client.onNotification('turn/completed', (params) => {
      resolve((params as TurnCompleted).turn);
    });
    client.onClose(reject);
  });
  // The process can end before the turn is waited for.
  completed.catch(() => undefined);
  const servers = outsideServersOff(await effectiveConfig(client, cwd), true);
  const { thread } = await client.request<{ thread: { id: string } }>('thread/start', {
    cwd,
    model: modelId ?? (await smallModel(client)),
    ephemeral: true,
    baseInstructions: instructions,
    approvalPolicy: 'never',
    sandbox: 'read-only',
    serviceTier: 'default',
    config: { ...servers.config, ...BARE },
  });
  await client.request('turn/start', {
    threadId: thread.id,
    effort,
    input: [{ type: 'text', text: prompt }],
  });
  const { status, error } = await completed;
  if (status !== 'completed') throw new Error(error?.message ?? 'Codex did not answer.');
  return { text, tokens };
}
