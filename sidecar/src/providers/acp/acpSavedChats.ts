import { homedir } from 'node:os';
import type {
  ContentChunk,
  InitializeResponse,
  SessionNotification,
} from '@agentclientprotocol/sdk/unstable';
import type { TranscriptEvent } from '@droidex/protocol';
import { VISUALS_GUIDANCE } from '../../sessionGuidance.js';
import type { StoredMessageLine } from '../../sessionTranscriptParser.js';
import { withoutLaunchGuidance } from '../../toolGuide.js';
import {
  addBlock,
  assistantBlock,
  messageLine,
  toolResultBlock,
  type ContentBlock,
} from '../ProviderTranscriptFile.js';
import type { SavedChat, SavedChatReplay } from '../session.js';
import { promptWithoutTurnAttachments } from '../turnAttachments.js';
import type { AcpClient } from './acpClient.js';
import { AcpEvents } from './acpEvents.js';
import {
  acceptHarness,
  ASKS_NOTHING,
  createHarnessClient,
  explainFailedStart,
  harnessError,
  harnessEventsConfig,
  type AcpHarness,
} from './acpHarness.js';
import { drawnCall, harnessCall, type HarnessCall } from './acpHarnessTools.js';

/** The chats a harness keeps itself, as its own server lists them. No model is called. */
export function listSavedChats(harness: AcpHarness, signal: AbortSignal): Promise<SavedChat[]> {
  return withServer(harness, homedir(), signal, {}, async ({ connection }, initialized) => {
    if (!initialized.agentCapabilities?.sessionCapabilities?.list)
      throw new Error(`Update ${harness.definition.name} in Settings to import its chats.`);
    const chats: SavedChat[] = [];
    let cursor: string | null | undefined;
    do {
      const page = await connection.agent.request('session/list', cursor ? { cursor } : {}, {
        cancellationSignal: signal,
        stopWaitingOnCancel: true,
      });
      for (const { sessionId, cwd, title, updatedAt } of page.sessions)
        chats.push({
          id: sessionId,
          cwd,
          title: title ?? '',
          updatedAt: Date.parse(updatedAt ?? '') || 0,
        });
      cursor = page.nextCursor;
    } while (cursor);
    return chats;
  });
}

/** What was said in a saved chat, as the harness replays it when it loads one. */
export function replaySavedChat(
  harness: AcpHarness,
  chat: SavedChat,
  signal: AbortSignal,
): Promise<SavedChatReplay> {
  const replay = chatReplay(harness, chat);
  const update = (notification: SessionNotification) => {
    if (notification.sessionId === chat.id) replay.take(notification);
  };
  return withServer(harness, chat.cwd, signal, { update }, async ({ connection }) => {
    const { sessionMeta } = harness.runtime;
    const { configOptions } = await connection.agent.request(
      'session/load',
      {
        sessionId: chat.id,
        cwd: chat.cwd,
        mcpServers: [],
        ...(sessionMeta ? { _meta: { ...sessionMeta } } : {}),
      },
      { cancellationSignal: signal, stopWaitingOnCancel: true },
    );
    const current = (category: string) =>
      configOptions?.find((option) => option.category === category)?.currentValue;
    const model = current('model');
    const effort = current('thought_level');
    return {
      lines: replay.finish(),
      ...(typeof model === 'string' ? { modelId: model } : {}),
      ...(typeof effort === 'string' ? { reasoningEffort: effort } : {}),
    };
  });
}

async function withServer<T>(
  harness: AcpHarness,
  cwd: string,
  signal: AbortSignal,
  handlers: { update?: (notification: SessionNotification) => void },
  use: (client: AcpClient, initialized: InitializeResponse) => Promise<T>,
): Promise<T> {
  const client = createHarnessClient(harness, { cwd }, { ...ASKS_NOTHING, ...handlers });
  try {
    const initialized = await client.initialize(signal);
    await acceptHarness(harness, client, initialized, signal);
    return await use(client, initialized);
  } catch (error) {
    if (signal.aborted)
      throw new Error(`${harness.definition.name} took too long to answer. Try again.`);
    const explained = await explainFailedStart(harness, await client.diagnostic(error));
    throw harnessError(harness.definition, explained);
  } finally {
    await client.stop();
  }
}

/** DROIDEX tells some harnesses its guidance with a prompt, and they keep the two as one. */
const withoutGuidance = (prompt: string) =>
  withoutLaunchGuidance(prompt)
    .replace(VISUALS_GUIDANCE, () => '')
    .trim();

/** Turns what a harness sends as it loads a chat into the lines of a transcript. */
function chatReplay(harness: AcpHarness, chat: SavedChat) {
  const { runtime } = harness;
  const events = new AcpEvents(harnessEventsConfig(harness), chat.id, chat.id);
  const lines: StoredMessageLine[] = [];
  const calls = new Map<string, HarnessCall>();
  const callBlocks = new Map<string, ContentBlock>();
  const answers: ContentBlock[][] = [];
  let answer: ContentBlock[] | undefined;
  // The prompt being sent, which can come in pieces.
  let prompt: { id: unknown; block?: { type: 'text'; text: string } } | undefined;
  let hasPrompt = false;

  const add = (event: TranscriptEvent, ts: number) => {
    const result = toolResultBlock(event);
    if (result) {
      lines.push(messageLine('user', [result], event.id, ts));
      answer = undefined;
      return;
    }
    const block = assistantBlock(event);
    if (!block) return;
    const known = event.toolUseId ? callBlocks.get(event.toolUseId) : undefined;
    if (known) {
      Object.assign(known, block);
      return;
    }
    if (event.toolUseId) callBlocks.set(event.toolUseId, block);
    if (!answer) {
      answer = [];
      answers.push(answer);
      lines.push(messageLine('assistant', answer, event.id, ts));
    }
    addBlock(answer, block);
  };
  // A call still open when its turn is over was cut off. Its answer never came.
  const endTurn = (ts: number) => {
    for (const { transcript } of events.interrupt())
      if (transcript?.kind === 'tool_result') add(transcript, ts);
    answer = undefined;
  };
  const addPrompt = (update: ContentChunk, ts: number) => {
    const id = update.messageId ?? update._meta?.messageId;
    if (!prompt || prompt.id !== id) {
      endTurn(ts);
      prompt = { id };
      hasPrompt = true;
    }
    const { content } = update;
    const text =
      content.type === 'text' ? promptWithoutTurnAttachments(withoutGuidance(content.text)) : '';
    if (!text || text.startsWith('<droidex>')) return;
    if (prompt.block) {
      prompt.block.text += `\n${text}`;
      return;
    }
    prompt.block = { type: 'text', text };
    lines.push(messageLine('user', [prompt.block], `import-${String(lines.length)}`, ts));
  };

  return {
    take({ update, _meta }: SessionNotification) {
      // Grok says when each update happened. The others do not.
      const said = _meta?.agentTimestampMs;
      const ts = typeof said === 'number' ? said : chat.updatedAt;
      if (update.sessionUpdate === 'user_message_chunk') {
        addPrompt(update, ts);
        return;
      }
      // Nothing comes before a chat's first prompt but what the harness says as it starts.
      if (!hasPrompt) return;
      let shown = update;
      if (update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update') {
        const call = harnessCall(update, calls.get(update.toolCallId), runtime, new Map());
        calls.set(update.toolCallId, call);
        shown = drawnCall(update, call);
      }
      for (const { transcript } of events.map({ sessionId: chat.id, update: shown }))
        if (transcript) {
          prompt = undefined;
          add(transcript, ts);
        }
    },
    finish(): StoredMessageLine[] {
      endTurn(chat.updatedAt);
      // The message a piece of text belongs to matters only until the pieces are joined.
      for (const block of answers.flat()) if ('textUpdate' in block) delete block.textUpdate;
      return lines;
    },
  };
}
