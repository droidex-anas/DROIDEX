import { tmpdir } from 'node:os';
import { SMALL_MODEL_PROVIDERS, type ProviderKind, type SessionSummary } from '@droidex/protocol';
import { errMsg } from '../../errors.js';
import type { TypedMessage } from '../../library/learnedMemories.js';
import { ownChats, typedIn } from '../typedIn.js';
import type { AskedModel, IdeaReaderHost } from '../tasks/IdeaReader.js';
import { LONGEST_TYPED, mayHoldSecret } from '../tasks/taskSignals.js';
import { promptHash } from '../tasks/typedMessages.js';
import { HabitsFile } from './HabitsFile.js';
import { HABIT_INSTRUCTIONS, habitPrompt, habitsIn } from './habitQuestion.js';

export interface HabitLearnerHost extends Omit<
  IdeaReaderHost,
  'settings' | 'wants' | 'pullRequests' | 'asks' | 'isAutomationRun'
> {
  /** The model the user picked, or a small one, of this chat's harness if there is a chat. */
  asks: (chat: SessionSummary | undefined) => AskedModel | undefined;
  /** Predictions are on, and learning for them is too. */
  isOn: () => boolean;
  mayRead: (cwd: string) => boolean;
  changed: (habits: string[]) => void;
}

const MINUTE = 60 * 1_000;
const DAY = 24 * 60 * MINUTE;
const LOOKS_EVERY = 10 * MINUTE;
const TAKES_AT_MOST = 5 * MINUTE;
const READS_BACK = 30 * DAY;
/** From sending a prompt until its chat has it, which can take as long as the turn that runs. */
const ARRIVES_WITHIN = 60 * MINUTE;
/** What one question to a small model holds: about 4,000 tokens. */
const MOST_MOMENTS = 40;
/** Fewer say little about anyone, and nothing new about someone already known. */
const FEWEST_NEW = 10;

/**
 * Learns what the user tends to ask for after a reply, and how they write, so
 * that guesses come closer. Each time it starts over from what they typed last,
 * so a habit they gave up fades. It works at most once a day and only while no
 * agent does.
 */
export class HabitLearner {
  private readonly timer: NodeJS.Timeout;
  private running?: AbortController;

  constructor(
    private readonly host: HabitLearnerHost,
    /** Changes with the questions, which then need habits learned for them. */
    private readonly question: string,
    private readonly file = new HabitsFile(),
  ) {
    this.timer = setInterval(() => void this.look(), LOOKS_EVERY);
    this.timer.unref();
  }

  /** What goes along with a guess. */
  get habits(): string[] {
    return this.host.isOn() ? this.file.current.habits : [];
  }

  /** Every line there is, to look through in Settings. */
  list(): void {
    this.host.changed(this.file.current.habits);
  }

  /** The user typed this after a reply. */
  typed(appSessionId: string, prompt: string): void {
    if (!this.host.isOn() || prompt.length > LONGEST_TYPED || mayHoldSecret(prompt)) return;
    const now = Date.now();
    const typed = this.file.current.typed.filter(({ ts }) => now - ts < READS_BACK);
    this.save({ typed: [...typed, { appSessionId, prompt: promptHash(prompt), ts: now }] });
  }

  remove(habit: string): void {
    const { habits, turnedDown } = this.file.current;
    if (!habits.includes(habit)) return;
    this.stop();
    this.save({
      habits: habits.filter((other) => other !== habit),
      turnedDown: [...turnedDown, habit],
    });
    this.list();
  }

  /** What was typed until now teaches nothing any more. */
  clear(): void {
    this.stop();
    this.save({ habits: [], turnedDown: [], typed: [] });
    this.list();
  }

  /** A folder is no longer to be read, and any line may come from there. */
  forgetSources(): void {
    this.stop();
    this.save({ habits: [], question: '' });
    this.list();
  }

  /** What it is learning may no longer be wanted. */
  stop(): void {
    this.running?.abort();
  }

  close(): void {
    clearInterval(this.timer);
    this.stop();
  }

  async look(): Promise<void> {
    if (!this.host.isOn() || this.running || this.host.isAgentWorking()) return;
    const { typed, lookedAt, question, readTo } = this.file.current;
    const learnedTo = question === this.question ? readTo : 0;
    const isNew = ({ ts }: { ts: number }) => ts > learnedTo;
    if (typed.filter(isNew).length < FEWEST_NEW || Date.now() - lookedAt < DAY) return;
    const chats = this.typedChats();
    const model = this.host.asks(chats.find(({ provider }) => isSmallModelProvider(provider)));
    if (!model) return;
    const running = (this.running = new AbortController());
    const signal = AbortSignal.any([running.signal, AbortSignal.timeout(TAKES_AT_MOST)]);
    try {
      await this.host.whenHistoryKnown();
      const moments = await this.moments(
        chats.filter((chat) => staysWithItsCompany(chat, model)),
        signal,
      );
      if (this.host.isAgentWorking()) return;
      signal.throwIfAborted();
      this.save({ lookedAt: Date.now() });
      if (moments.filter(isNew).length < FEWEST_NEW) return;
      const { turnedDown } = this.file.current;
      const answer = await this.host.ask(
        model.provider,
        {
          cwd: tmpdir(),
          modelId: model.modelId,
          effort: model.effort,
          instructions: HABIT_INSTRUCTIONS,
          prompt: habitPrompt(moments, turnedDown),
        },
        signal,
      );
      signal.throwIfAborted();
      const learned = habitsIn(answer.text, moments.length);
      if (!learned) throw new Error('The model gave an answer DROIDEX could not use.');
      this.save({
        habits: learned.filter((line) => !turnedDown.includes(line)),
        readTo: moments[moments.length - 1].ts,
        question: this.question,
      });
      this.list();
      console.log(`Learned habits for predictions: ${String(answer.tokens)} tokens`);
    } catch (error) {
      if (!running.signal.aborted) console.error(`Could not learn habits: ${errMsg(error)}`);
    } finally {
      this.running = undefined;
    }
  }

  /** Where the user typed something lately, the one they typed in last first. */
  private typedChats(): SessionSummary[] {
    const typedAt = new Map(
      this.file.current.typed.map(({ appSessionId, ts }) => [appSessionId, ts]),
    );
    const at = ({ appSessionId }: SessionSummary) => typedAt.get(appSessionId) ?? 0;
    return ownChats(this.host, Date.now() - READS_BACK)
      .filter((chat) => at(chat) > 0 && this.host.mayRead(chat.cwd))
      .sort((left, right) => at(right) - at(left));
  }

  /** What the user typed by hand in answer to a reply, oldest first. */
  private async moments(chats: SessionSummary[], signal: AbortSignal): Promise<TypedMessage[]> {
    const { typed } = this.file.current;
    const wanted = chats.map(({ appSessionId }) => {
      const here = typed.filter((sent) => sent.appSessionId === appSessionId);
      return {
        appSessionId,
        since: Math.min(...here.map(({ ts }) => ts)) - MINUTE,
        prompts: here.map(({ prompt }) => prompt),
      };
    });
    const messages = (await typedIn(this.host, chats, wanted, signal)) ?? [];
    // One message each: the same words may come again, typed or from a guess.
    const arrived = new Set<TypedMessage>();
    for (const sent of typed) {
      const message = messages.find(
        (other) =>
          !arrived.has(other) &&
          other.appSessionId === sent.appSessionId &&
          other.prompt === sent.prompt &&
          other.ts > sent.ts - MINUTE &&
          other.ts < sent.ts + ARRIVES_WITHIN,
      );
      if (message) arrived.add(message);
    }
    return messages
      .filter((message) => message.before && arrived.has(message))
      .slice(-MOST_MOMENTS);
  }

  private save(change: Parameters<HabitsFile['change']>[0]): void {
    this.file.change(change).catch((error: unknown) => {
      console.error(`Could not save the learned habits: ${errMsg(error)}`);
    });
  }
}

const isSmallModelProvider = (provider: ProviderKind): boolean =>
  SMALL_MODEL_PROVIDERS.some((able) => able === provider);

/** Without a model the user picked, a Claude Code chat never goes to OpenAI, nor a Codex one to Anthropic. */
const staysWithItsCompany = ({ provider }: SessionSummary, model: AskedModel): boolean =>
  model.modelId !== undefined || provider === model.provider || !isSmallModelProvider(provider);
