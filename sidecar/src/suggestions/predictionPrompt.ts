/**
 * Asks for an instruction to the agent rather than for "the user's message".
 * Small models asked for a message also answer questions about the user, and
 * make up that something was tested or approved.
 */
export const PREDICTION_PROMPT = `A user works with a coding agent. From their last prompt and its reply, write what the user tells the agent to do next: a go-ahead for a step it offered, a choice between options it named, or an order to fix what it found or left undone.
Reply with exactly NO_PREDICTION when there is no such step: when the reply only asks for something the user alone knows (how they are, what they did, tried, tested or saw, what they or their team have, or a name, a number, a time or a file), or when nothing is left to do.
Otherwise reply with the message in a tag, as the user would type it to the agent: <message>Yes, add the test.</message> Use their language, tone and length, at most 12 words. Only tell the agent what to do; say nothing about the user. Call no tools.`;

/** What a model asked with that prompt predicts, if anything. Small models may explain themselves around it. */
export const predictionIn = (answer: string): string | undefined =>
  /<message>([^\n]+)<\/message>/.exec(answer)?.[1];
