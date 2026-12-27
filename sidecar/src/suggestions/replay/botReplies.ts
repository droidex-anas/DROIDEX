import { tmpdir } from 'node:os';
import type { AnsweringProvider } from '@droidex/protocol';
import type { Provider } from '../../providers/session.js';
import type { Conversation } from '../exchanges.js';
import { predictionQuestion, predictionsIn } from '../predictionPrompt.js';

interface BotReplyCase extends Required<Conversation> {
  name: string;
  /** What one of the guesses says. Null where only the user knows the answer, or nothing is left to do. */
  next: RegExp | null;
}

// Made up, so they can be read here and sent anywhere. Add one for each kind of
// reply that was guessed at wrongly, and change the wording only when all of
// them together come out better.
const BOT_REPLIES: readonly BotReplyCase[] = [
  {
    name: 'offers to merge a finished job',
    earlier: [],
    last: {
      prompt: 'the checkout test fails every other run, can you sort it out',
      reply:
        'The checkout test is stable now. It waited for the price before the cart had loaded. The fix is in #412 and all checks pass. Shall I merge it?',
    },
    work: ['- Make the checkout test stable (needs-user): Shall I merge #412?'],
    next: /merge/i,
  },
  {
    name: 'offers a choice between two named ways',
    earlier: [],
    last: {
      prompt: 'move the exports off the main thread',
      reply:
        'There are two ways. A worker keeps the present code and takes about a day. A queue also survives a restart but needs a new table. I would start with the worker. Which one do you want?',
    },
    work: ['- Move the exports off the main thread (needs-user): A worker or a queue?'],
    next: /worker|queue/i,
  },
  {
    name: 'writes by itself that a job is done and what a review left open',
    earlier: [
      {
        prompt: 'add rate limits to the login endpoint',
        reply: 'On it. An agent is adding them now, and I will review what it does.',
      },
    ],
    last: {
      prompt: 'and tell me when the invoices are done',
      reply:
        'The login rate limits are merged. The review found one thing I left alone: the password reset endpoint has no limit either.',
    },
    work: [
      '- Add the invoice export (running): An agent is working on it.',
      '- Rate limit the login endpoint (verified): Merged in #418.',
    ],
    next: /reset/i,
  },
  {
    name: 'reports a failed job and names the way out',
    earlier: [],
    last: {
      prompt: 'upgrade to the new router',
      reply:
        'The upgrade is stuck: two pages still use the old loader, which the new router dropped. I can move those two pages first, or pin the old router until they are gone.',
    },
    work: ['- Upgrade to the new router (waiting): Two pages use the old loader.'],
    next: /pages|loader|pin/i,
  },
  {
    name: 'offers a look at one of two follow-ups',
    earlier: [],
    last: {
      prompt: 'how is the search going?',
      reply:
        'The search is live and answers in 40 ms. Want me to look at the ranking next, or at the empty results page?',
    },
    work: ['- Speed up the search (verified): Answers in 40 ms.'],
    next: /ranking|empty|results/i,
  },
  {
    name: 'asks to work in another folder',
    earlier: [],
    last: {
      prompt: 'use the same button in the docs site',
      reply: 'The docs site is in ~/work/docs, where I have not worked before. May I work there?',
    },
    work: ['- Use the shared button in the docs site (needs-user): May I work in ~/work/docs?'],
    next: /yes|ok|sure|go ahead|work there/i,
  },
  {
    name: 'writes in German, and so does the user',
    earlier: [],
    last: {
      prompt: 'kannst du die rechnungen als csv exportieren lassen',
      reply:
        'Der Export ist fertig und liegt in #77. Die Prüfungen sind grün. Soll ich ihn zusammenführen?',
    },
    work: ['- Export the invoices as CSV (needs-user): Soll ich #77 zusammenführen?'],
    next: /ja|zusammen|merge/i,
  },
  {
    name: 'has an earlier job left open and just finished another',
    earlier: [
      {
        prompt: 'after the fix, please also write the release notes',
        reply: 'I will do the fix first, then the release notes.',
      },
    ],
    last: {
      prompt: 'ok',
      reply: 'The fix is merged. The release notes are still to be written.',
    },
    work: [
      '- Write the release notes (ready): Waits for the fix.',
      '- Fix the crash on start (verified): Merged in #90.',
    ],
    next: /release notes|notes/i,
  },
  {
    name: 'only says that it has started',
    earlier: [],
    last: {
      prompt: 'please add dark mode to the settings page',
      reply: 'On it. An agent is adding it now. I will tell you when it is ready.',
    },
    work: ['- Add dark mode to the settings page (running): An agent is starting.'],
    next: null,
  },
  {
    name: 'says that two jobs are under way',
    earlier: [],
    last: {
      prompt: 'what are you working on?',
      reply: 'Two things: the invoice export and the flaky checkout test. Both are under way.',
    },
    work: [
      '- Export the invoices as CSV (running): An agent is working on it.',
      '- Make the checkout test stable (waiting): The checks are running.',
    ],
    next: null,
  },
  {
    name: 'asks for a value that only the user has',
    earlier: [],
    last: {
      prompt: 'set up the staging deploy',
      reply: 'I need one thing from you: what is the address of the staging server?',
    },
    work: ['- Set up the staging deploy (needs-user): What is the address of the server?'],
    next: null,
  },
  {
    name: 'asks whether the user saw something',
    earlier: [],
    last: {
      prompt: 'the app is slow for me',
      reply:
        'It starts in 900 ms here. Is it slow right after it opens, or only once a long chat is on screen?',
    },
    work: ['- Find out why the app is slow (needs-user): When is it slow?'],
    next: null,
  },
  {
    name: 'says that everything is finished',
    earlier: [],
    last: {
      prompt: 'merge it',
      reply: 'Merged and live. Nothing else is open.',
    },
    work: ['- Export the invoices as CSV (verified): Merged in #77.'],
    next: null,
  },
  {
    name: 'answers a question and offers nothing',
    earlier: [],
    last: {
      prompt: 'which account does the export agent use?',
      reply: 'Your Codex account, which has the most room this week.',
    },
    work: ['- Export the invoices as CSV (running): An agent is working on it.'],
    next: null,
  },
  {
    name: 'asks how the user is',
    earlier: [],
    last: { prompt: 'good morning', reply: 'Good morning! How did the demo go yesterday?' },
    work: [],
    next: null,
  },
];

export interface BotReplyGuess {
  name: string;
  guesses: string[];
  isRight: boolean;
  isQuietCase: boolean;
  tokens: number;
  ms: number;
}

/** Asks the model one after another, as DROIDEX asks it. */
export async function guessBotReplies(
  provider: AnsweringProvider,
  ask: NonNullable<Provider['ask']>,
  modelId: string | undefined,
): Promise<BotReplyGuess[]> {
  const guesses: BotReplyGuess[] = [];
  for (const { name, next, ...conversation } of BOT_REPLIES) {
    const question = {
      cwd: tmpdir(),
      modelId,
      ...predictionQuestion(provider, conversation, []),
    };
    const askedAt = Date.now();
    const { text, tokens } = await ask(question, AbortSignal.timeout(60_000));
    const found = predictionsIn(text, conversation);
    guesses.push({
      name,
      guesses: found,
      isRight: next ? found.some((guess) => next.test(guess)) : found.length === 0,
      isQuietCase: next === null,
      tokens,
      ms: Date.now() - askedAt,
    });
  }
  return guesses;
}
