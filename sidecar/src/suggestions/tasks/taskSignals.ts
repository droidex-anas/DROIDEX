import type { OpenKind } from './reconcileTasks.js';
import { startsWithVerb, termsOf } from './taskWords.js';

// Work the user says is not finished, read only from words that say so outright.
// A phrase these rules are unsure about is left out: no suggestion is better
// than a wrong one.

export interface SaidTask {
  kind: OpenKind;
  /** What is left to do, in the speaker's words. */
  subject: string;
  /** The sentence it came from. */
  quote: string;
}

const LONGEST_SUBJECT = 90;
// A longer message is mostly material pasted in, which is not the user's ask.
export const LONGEST_TYPED = 1_500;

// A known prefix or a long random run is a key, and so may be what follows the
// word for one or stands before the host in an address.
const SECRET =
  /\b(?:sk|pk|rk|gh[opsu]|github_pat|xox[a-z]|AKIA|AIza|eyJ)[-_\w]{8,}|\b(?=\w*\d)(?=\w*[a-z])\w{32,}\b|\b(?:password|passwd|passphrase|passcode|secret|token|api[- _]?key|credential)s?(?:\s*(?:[:=]|(?:is|are)\b)|\s+(?:for|to|of|on|in)\s(?:[^.!?\n]|\.(?=\w)){1,40}?\s(?:is|are)\b)|\blogins?\s*(?:[:=]|(?:is|are)\s+\S+\s*[/:])|:\/\/[^\s/@]*:[^\s/@]+@/i;

const KEY =
  /\b(?:(?:sk|pk|rk)[-_]|gh[opsu]_|github_pat_|xox[a-z]-|AKIA|AIza|eyJ)[-_\w]{8,}|:\/\/[^\s/@]*:[^\s/@]+@/;

/** Only what is a key by its shape: a brief about sign-in code talks of tokens all the time. */
export const holdsKey = (text: string): boolean => KEY.test(text);

export const mayHoldSecret = (text: string): boolean => SECRET.test(text);

const LEAD = /^(?:(?:ok(?:ay)?|so|and|also|then|but|please|now|yeah|yes|well|bro|hey)[\s,]+)+/i;
const WISH =
  /^(?:(?:i|we)(?:'d| would)? (?:want|need|have|like|still need|still have) to|(?:i|we)(?:'ll| will| can| should| could)|let'?s)\s+/i;
const PUT_OFF =
  /[\s,]+(?:(?:for |some ?time |a bit |much )?later(?: on)?|next|afterwards|another time|some other time|at some point|eventually|some ?day|after (?:this|that)|in (?:a|the next|another) (?:follow-?up|pr|chat|session))[.!]*$/i;

const USER_RULES: readonly { kind: OpenKind; pattern: RegExp }[] = [
  { kind: 'deferred', pattern: /^(?:i|we) still (?:need|have) (?:to )?(.+)$/i },
  { kind: 'deferred', pattern: /^(?:don'?t|do not) (?:let me )?forget (?:to |about )(.+)$/i },
  { kind: 'deferred', pattern: /^remind me (?:later )?to (.+)$/i },
  { kind: 'deferred', pattern: /^(?:later|to-?do|next(?: up)?)\s*[:,]\s*(.+)$/i },
  {
    kind: 'deferred',
    pattern:
      /^(?:let'?s )?(?:leave|skip|park|defer|postpone) (.+?)(?: for (?:now|later)| until later)[.!]*$/i,
  },
  { kind: 'blocker', pattern: /^(.+?) (?:is|are) (?:still )?blocked(?: (?:on|by) .+)?$/i },
];

/** The unfinished work the user's message states, if it states any. */
export function saidTasks(text: string): SaidTask[] {
  if (text.length > LONGEST_TYPED) return [];
  return ownLines(text)
    .flatMap(sentencesOf)
    .flatMap((sentence) => userTask(sentence) ?? []);
}

function userTask(sentence: string): SaidTask | undefined {
  const words = sentence.replace(LEAD, '');
  if (words.endsWith('?')) return undefined;
  const ruledTask = ruled(words, sentence);
  if (ruledTask) return ruledTask;
  if (!PUT_OFF.test(words)) return undefined;
  const subject = words.replace(PUT_OFF, '').replace(WISH, '');
  return startsWithVerb(subject) ? said('deferred', subject, sentence) : undefined;
}

function ruled(words: string, quote: string): SaidTask | undefined {
  for (const { kind, pattern } of USER_RULES) {
    const subject = pattern.exec(words)?.[1];
    if (subject) return said(kind, subject, quote);
  }
  return undefined;
}

function said(kind: OpenKind, raw: string, quote: string): SaidTask | undefined {
  const subject = plain(raw)
    .replace(/^(?:the|a|an) /i, '')
    .replace(/[\s.,;:!]+$/, '');
  // A task named only by "it" or "that" says nothing on a new chat's screen.
  if (
    /^(?:it|this|that|these|those|them|what|which|who|there|nothing|none|no|everything|all)\b/i.test(
      subject,
    )
  )
    return undefined;
  if (subject.length > LONGEST_SUBJECT || termsOf(subject).length < 2) return undefined;
  if (mayHoldSecret(quote)) return undefined;
  return { kind, subject, quote: plain(quote) };
}

/** The lines the author wrote: code, quotes, tables and pasted blocks are someone else's words. */
export function ownLines(text: string): string[] {
  return text
    .replace(/(```|~~~)[\s\S]*?(?:\1|$)/g, '\n')
    .replace(/<([a-z][\w-]*)[^>]*>[\s\S]*?<\/\1>/gi, '\n')
    .split('\n')
    .filter((line) => line.trim() && !/^\s*[>|]/.test(line));
}

export const sentencesOf = (line: string): string[] =>
  plain(line)
    .split(/(?<=[.!?;])\s+/)
    .filter(Boolean);

const plain = (text: string): string =>
  text
    .replace(/^\s*(?:[-*•]|\d+[.)]|#+)\s+/, '')
    .replace(/\[([^[\]]+)\]\([^()]*\)/g, '$1')
    .replace(/[*_`]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
