import type { z } from 'zod/v3';
import type { SessionSummary } from './sessions.js';
import type {
  sessionTeammateSchema,
  teammatesCommandSchema,
  teammateSchema,
} from './wire/teammates.js';

/** A saved way to start a chat: a named agent with its own instructions, AI and autonomy. */
export type Teammate = z.infer<typeof teammateSchema>;
export type SessionTeammate = z.infer<typeof sessionTeammateSchema>;

export type TeammatesCommand = z.infer<typeof teammatesCommandSchema>;
export type TeammatesEvent =
  /** Every window gets each change. A save, removal or reset is done once this carries its requestId, and refused by an `error` that does. */
  | {
      type: 'teammates.items';
      teammates: Teammate[];
      /** All ready-made teammates DROIDEX comes with. Saving one adds it; Reset goes back to it. */
      presets: Teammate[];
      requestId?: string;
    }
  /** The last answer in one of a teammate's chats. */
  | { type: 'teammates.reply'; appSessionId: string; text: string }
  /** What a teammate remembers. An edit is done once this carries its requestId. */
  | {
      type: 'teammates.memory';
      id: string;
      lines: TeammateMemoryLine[];
      requestId?: string;
    }
  /** What a teammate on Auto would run on now. */
  | ({ type: 'teammates.choice'; id: string } & Pick<
      SessionSummary,
      'provider' | 'droidProfile' | 'modelId' | 'reasoningEffort'
    >);

export interface TeammateMemoryLine {
  id: string;
  text: string;
  /** When it was last written, in ms. */
  at: number;
  /** The repository it holds in, when not everywhere. */
  where?: string;
}

/** Who asked a teammate when that was not a chat but Bot, whose own chats come and go. */
export const BOT_ASKER = 'bot';
export const TEAMMATE_INSTRUCTIONS_LIMIT = 8_192;
/** What the user types after @, so it holds no spaces. */
export const TEAMMATE_NAME = /^[\p{L}\p{N}_-]{1,40}$/u;

/** How it introduces itself once it is called `to`. */
export const renamedHello = (hello: string, from: string, to: string): string =>
  hello.replace(/[\p{L}\p{N}_-]+/gu, (word) => (word === from ? to : word));
/** A teammate's name after `@`. It ends where a path, an address or a longer word would go on. */
export const TEAMMATE_TAG = '@([\\p{L}\\p{N}_-]+)(?![\\p{L}\\p{N}_/@-]|\\.[\\p{L}\\p{N}])';

/** What a chat says once DROIDEX asked a teammate about the pull request it opened. `chat` is the teammate's conversation. */
export const pullRequestAsk = (name: string, url: string, chat: string): string =>
  `Asked ${name} to look at ${url} (chat ${chat})`;
export const PULL_REQUEST_ASK = /^Asked (\S+) to look at \S+ \(chat (\S+)\)$/;

/** The id of the teammate a chat belongs to: its conversation, a job of its, or a chat it started. */
export function teammateOf({
  teammate,
  startedBy,
}: Pick<SessionSummary, 'teammate' | 'startedBy'>): string | undefined {
  return teammate?.id ?? (startedBy?.by === 'chat' ? startedBy.teammateId : undefined);
}

/** The id of the teammate whose own conversation a chat is. */
export function ownTeammateId(chat: SessionSummary | undefined): string | undefined {
  return chat?.teammate?.own ? chat.teammate.id : undefined;
}

/** A teammate's conversation with the user, oldest chat first: another AI goes on in a new chat. */
export function ownChats(chats: readonly SessionSummary[], teammateId: string): SessionSummary[] {
  return chats
    .filter((chat) => ownTeammateId(chat) === teammateId)
    .sort((one, other) => one.createdAt - other.createdAt);
}

/** False once the user picked another harness or login for the teammate than the chat runs on. */
export function continuesIn({ ai }: Teammate, chat: SessionSummary): boolean {
  if (ai.use !== 'picked') return true;
  if (ai.harness !== chat.provider) return false;
  return ai.harness !== 'droid' || (ai.droidProfile ?? 'main') === (chat.droidProfile ?? 'main');
}
