import type { ProjectWaiting, TranscriptEvent } from '@droidex/protocol';

// How the sidecar passes the user's answer to a question, or their own words
// on any other item, on to the lead (ProjectService.answer); the two must stay
// in step.
const ANSWERED = /^(?:You asked|About): ([\s\S]+?)\nThe user (?:answered|said): ([\s\S]+)$/;

/** The words a wake passes the user's answer on to the lead in. */
export function wakeWords(kind: ProjectWaiting['kind'], prompt: string, answer: string): string {
  return kind === 'question'
    ? `You asked: ${prompt}\nThe user answered: ${answer}`
    : `About: ${prompt}\nThe user said: ${answer}`;
}

/** A prompt and the user's answer to it, when a wake's words are one. */
export function answeredWords(words: string): { prompt: string; answer: string } | null {
  const match = ANSWERED.exec(words.trim());
  return match ? { prompt: match[1], answer: match[2] } : null;
}

// How the sidecar keeps every other answer in the lead's chat
// (ProjectRuntime.recordAnswer); the two must stay in step.
const RECORDED = /^Asked: ([\s\S]+)\nAnswered: (.+)$/;

/** A prompt and the user's answer to it, when an event is the lead's chat keeping one. */
export function recordedAnswer({
  kind,
  text,
}: TranscriptEvent): { prompt: string; answer: string } | null {
  const match = kind === 'status' && text ? RECORDED.exec(text) : null;
  return match ? { prompt: match[1], answer: match[2] } : null;
}

/** Whether one of these events is a wake that passes on exactly these words. */
export function answerRecorded(events: readonly TranscriptEvent[], words: string): boolean {
  return events.some(
    ({ author, kind, text }) =>
      author === 'user' &&
      kind === 'text' &&
      text !== undefined &&
      (text.endsWith(words) || text.includes(`${words}\n`)),
  );
}
