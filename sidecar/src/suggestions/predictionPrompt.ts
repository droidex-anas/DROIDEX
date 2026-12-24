import type { AnsweringProvider } from '@droidex/protocol';
import type { ProviderQuestion } from '../providers/session.js';

/** Enough of a long prompt, and of the end of a reply, to know what comes next. */
const PROMPT_READ = 1_000;
const REPLY_READ = 2_000;

// Asks for an order to the agent rather than for "the user's message". Small
// models asked for a message also answer questions only the user can, and make
// up that something was tested or approved.
const INSTRUCTIONS = `A user works with a coding agent. From their last prompt and its reply, write what the user tells the agent to do next: a go-ahead for a step it offered, a choice between options it named, or an order to fix what it found or left undone.
Reply with exactly NO_PREDICTION when there is no such step: when the reply only asks for something the user alone knows (how they are, what they did, tried, tested or saw, what they or their team have, or a name, a number, a time or a file), or when nothing is left to do.
Otherwise reply with the message in a tag, as the user would type it to the agent: <message>Yes, add the test.</message> Use their language, tone and length, at most 12 words. Only tell the agent what to do; say nothing about the user. Call no tools.`;

// Said again after the reply for Claude, because Claude Code adds lines of its
// own to a question, and with those in between Haiku still made up a value now
// and then. Luna needs no reminder, and took it as a reason not to answer "Should I?".
const CLAUDE_REMINDER =
  '\nWhat does the user tell the agent to do next? NO_PREDICTION if the reply is waiting for information from them, such as a name, a value, or whether something happened.';

export function predictionQuestion(
  provider: AnsweringProvider,
  prompt: string,
  reply: string,
): Pick<ProviderQuestion, 'instructions' | 'prompt'> {
  return {
    instructions: INSTRUCTIONS,
    prompt: `<user>\n${prompt.slice(0, PROMPT_READ)}\n</user>\n<reply>\n${reply.slice(-REPLY_READ)}\n</reply>${provider === 'claude' ? CLAUDE_REMINDER : ''}`,
  };
}

/** What the answer to that question predicts, if anything. Small models may explain themselves around it, or put the refusal in the tag. */
export const predictionIn = (answer: string): string | undefined =>
  /<message>(?!\s*NO_PREDICTION)([^\n]+)<\/message>/.exec(answer)?.[1];
