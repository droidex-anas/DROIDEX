import type { AnsweringProvider } from '@droidex/protocol';
import type { ProviderQuestion } from '../providers/session.js';
import type { Conversation } from './exchanges.js';

/** Enough of a long prompt, and of the end of a reply, to know what comes next. */
const PROMPT_READ = 1_000;
const REPLY_READ = 2_000;
/** Of the exchanges before it, enough to know what the user is working through. */
const EARLIER_READ = 300;
export const EARLIER_EXCHANGES = 4;

// Asks for an order to the agent rather than for "the user's message". Small
// models asked for a message also answer questions only the user can, and make
// up that something was tested or approved.
const INSTRUCTIONS = `A user works with a coding agent. From the chat, write what the user tells the agent to do next: a go-ahead for a step it offered, a choice between options it named, an order to fix what it found or left undone, or the next open step of what the user asked for earlier.
Anything the reply says the agent could do or look at next is such a step, also when it is part of a question, as in "Want me to check the API or the tests?". Pick the one that fits best what the user wanted so far. The reply already answers the user's last message, so never send that one again.
Reply with exactly NO_PREDICTION when there is no such step: when the reply only asks for something the user alone knows (how they are, what they did, tried, tested or saw, what they or their team have, or a name, a number, a time or a file), when it only asks what they want without naming a step, or when nothing is left to do.
Otherwise reply with the message in a tag, as the user would type it to the agent: <message>Yes, add the test.</message> Use their language, tone and length, at most 12 words. Only tell the agent what to do; say nothing about the user. Call no tools.
What came earlier in the chat only helps to understand its last reply. Never bring back work that was finished or turned down, and never take a value from there to answer a question.`;

// Said again after the reply for Claude, because Claude Code adds lines of its
// own to a question, and with those in between Haiku still made up a value now
// and then. Models on Droid go without: it makes them stay quiet at more offers,
// and a version that leaves out NO_PREDICTION makes them invent values.
const CLAUDE_REMINDER =
  '\nWhat does the user tell the agent to do next? Take a step the reply offers or leaves open. NO_PREDICTION if it names none, or if it is waiting for information from them, such as a name, a value, or whether something happened, even if one like it came up earlier.';

const HABITS_RULE =
  'What this user tends to ask for, and how they write. This only helps to choose between steps and to word the message. When the reply reports one change and a habit says what they ask for then, that is the next step. When it says that the work as a whole is complete, committed, merged or live, nothing is left to do, whatever the habits. Leave out a habit that this reply gives no reason for. A habit never answers a question that only the user can answer.';

// Only Bot has this. Its jobs go on by themselves, so what it said last names
// neither all of them nor how far they are. replay/botReplies.ts scores it.
const WORK_RULE =
  'The jobs the agent has in hand for this user, and those it finished lately. This only helps to choose a step that fits the reply and to call a job by its name. A job that is under way goes on by itself, so never tell the agent to start it or to carry on with it. A job never answers a question that only the user can answer.';

/** Habits are learned anew when it changes. */
export const PREDICTION_WORDING = INSTRUCTIONS + HABITS_RULE;

export function predictionQuestion(
  provider: AnsweringProvider,
  { last: { prompt, reply }, earlier, work = [] }: Conversation,
  habits: readonly string[],
): Pick<ProviderQuestion, 'instructions' | 'prompt'> {
  const before = earlier
    .slice(-EARLIER_EXCHANGES)
    .map(
      (exchange) =>
        `User: ${exchange.prompt.slice(0, EARLIER_READ)}\nAgent: ${exchange.reply.slice(-EARLIER_READ)}\n`,
    );
  const known =
    habits.length > 0 ? `<habits>\n${HABITS_RULE}\n${habits.join('\n')}\n</habits>\n` : '';
  const jobs = work.length > 0 ? `<work>\n${WORK_RULE}\n${work.join('\n')}\n</work>\n` : '';
  return {
    instructions: INSTRUCTIONS,
    prompt: `${known}${jobs}${before.length > 0 ? `<earlier>\n${before.join('')}</earlier>\n` : ''}<user>\n${prompt.slice(0, PROMPT_READ)}\n</user>\n<reply>\n${reply.slice(-REPLY_READ)}\n</reply>${provider === 'claude' ? CLAUDE_REMINDER : ''}`,
  };
}

/** What the answer to that question predicts, if anything. Small models may explain themselves around it, or put the refusal in the tag. */
export const predictionIn = (answer: string): string | undefined =>
  /<message>(?!\s*NO_PREDICTION)([^\n]+)<\/message>/.exec(answer)?.[1];
