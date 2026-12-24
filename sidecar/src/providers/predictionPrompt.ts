// Tools are named because a Codex sample that calls one comes back empty.
export const PREDICTION_PROMPT = `Write the message this user is most likely to send next, as if you were them: their language, tone and length, at most 12 words, ready to send. If the last reply found a problem, offered something, asked something or left a step undone, that is what they answer. Reply with the message alone. Call no tools. Never make up a fact for them. If that message would need one they have not given, such as a time, a name or a number, or nothing points to a next message, reply with exactly NO_PREDICTION.`;

/** What a model asked with that prompt predicts, if anything. */
export const predictionIn = (answer: string | null): string | undefined =>
  answer && !answer.includes('NO_PREDICTION') ? answer : undefined;
