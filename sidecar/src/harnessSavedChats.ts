import { stat } from 'node:fs/promises';
import {
  HARNESSES,
  isSafeNativeSessionId,
  type NativeSessionCandidate,
  type ServedImportProvider,
} from '@droidex/protocol';
import {
  BoundedTranscriptBuffer,
  buildTranscriptPayload,
  deriveTitle,
  type ImportedProviderTranscript,
} from './nativeSessionImport.js';
import type { Provider, SavedChat } from './providers/session.js';

/** The import asks for the list on every key typed, and each reading starts the harness. */
const FRESH_MS = 30_000;
/** Within what the window waits for a list and for an import. */
const LIST_MS = 12_000;
const REPLAY_MS = 15_000;

interface ChatList {
  chats: Promise<SavedChat[]>;
  /** Unset while the harness is still answering. */
  readAt?: number;
}

export type SavedChatsProvider = (
  kind: ServedImportProvider,
) => Pick<Provider, 'savedChats' | 'replaySavedChat'>;

/** The saved chats of the harnesses whose own server lists them. */
export class HarnessSavedChats {
  private readonly lists = new Map<ServedImportProvider, ChatList>();
  private readonly closing = new AbortController();

  constructor(private readonly provider: SavedChatsProvider) {}

  /** Whether its chats are at hand, without a wait for the harness. */
  isRead(provider: ServedImportProvider): boolean {
    const readAt = this.lists.get(provider)?.readAt;
    return readAt !== undefined && Date.now() - readAt < FRESH_MS;
  }

  async candidates(provider: ServedImportProvider): Promise<NativeSessionCandidate[]> {
    return (await this.chats(provider))
      .filter(({ id }) => isSafeNativeSessionId(id))
      .map((chat) => ({
        provider,
        nativeSessionId: chat.id,
        title: titleOf(provider, chat),
        cwd: chat.cwd,
        updatedAt: chat.updatedAt,
      }));
  }

  async transcript(
    provider: ServedImportProvider,
    nativeSessionId: string,
  ): Promise<ImportedProviderTranscript> {
    const { label } = HARNESSES[provider].sessionImport;
    const isPicked = ({ id }: SavedChat) => id === nativeSessionId;
    // The list it was picked from will do, however old.
    const known = await this.lists.get(provider)?.chats.catch(() => undefined);
    const chat = known?.find(isPicked) ?? (await this.chats(provider)).find(isPicked);
    if (!chat) throw new Error(`${label} no longer lists this session.`);
    // The harness opens a chat in its folder, and could not continue it without one.
    const folder = await stat(chat.cwd).catch(() => undefined);
    if (!folder?.isDirectory()) throw new Error(`The folder of this session is gone: ${chat.cwd}`);
    const replay = await this.provider(provider).replaySavedChat?.(chat, this.within(REPLAY_MS));
    const messages = new BoundedTranscriptBuffer();
    for (const line of replay?.lines ?? []) messages.push(line);
    if (!messages.hasUser()) throw new Error(`This ${label} session has no messages to import.`);
    return buildTranscriptPayload({
      appSessionId: chat.id,
      providerSessionId: chat.id,
      provider,
      cwd: chat.cwd,
      title: titleOf(provider, chat),
      settings: { modelId: replay?.modelId, reasoningEffort: replay?.reasoningEffort },
      updatedAt: chat.updatedAt,
      messageLines: messages.toJsonLines(),
    });
  }

  /** Stops the harnesses that are still answering. */
  close(): void {
    this.closing.abort();
  }

  private within(ms: number): AbortSignal {
    return AbortSignal.any([this.closing.signal, AbortSignal.timeout(ms)]);
  }

  private chats(provider: ServedImportProvider): Promise<SavedChat[]> {
    const known = this.lists.get(provider);
    if (known && (known.readAt === undefined || this.isRead(provider))) return known.chats;
    const chats = (async () =>
      (await this.provider(provider).savedChats?.(this.within(LIST_MS))) ?? [])();
    const list: ChatList = { chats };
    this.lists.set(provider, list);
    // A failure is kept as long, so that typing does not start the harness again and again.
    const settled = () => {
      list.readAt = Date.now();
    };
    void chats.then(settled, settled);
    return chats;
  }
}

/** Copilot names a chat after its whole first prompt, which DROIDEX can have written. */
function titleOf(provider: ServedImportProvider, { title }: SavedChat): string {
  const fallback = `${HARNESSES[provider].sessionImport.label} session`;
  return title.startsWith('<droidex') ? fallback : deriveTitle(title, fallback);
}
