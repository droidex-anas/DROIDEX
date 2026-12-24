import type { SuggestedTaskKind } from '@droidex/protocol';
import { startsWithVerb, termsOf } from './taskWords.js';

// Work a chat says is not finished, read only from words that say so outright.
// A phrase these rules are unsure about is left out: no suggestion is better
// than a wrong one.

export interface SaidTask {
  kind: SuggestedTaskKind;
  /** What is left to do, in the speaker's words. */
  subject: string;
  /** The sentence it came from. */
  quote: string;
}

const LONGEST_SUBJECT = 90;
// An agent's closing message is full of clauses. Only a short name for a piece of work makes a title.
const LONGEST_NAME_WORDS = 9;
const CLAUSE =
  /\b(?:is|are|was|were|has|have|had|do|does|did|can|could|will|would|should|may|might|must|still|already|now|i|you|we|he|she|they|it|\w+n't)\b|[:;]/i;
const NOT_A_NAME =
  /^(?:about|as|at|because|both|by|each|few|for|four|five|from|if|in|just|many|on|once|one|only|other|several|short|since|some|three|to|two|when|where|whether|while|with|without|\d+)\b/i;
// A longer message is mostly material pasted in, which is not the user's ask.
export const LONGEST_TYPED = 1_500;
// An agent says what it left undone at the end of its message.
const LONGEST_CLOSING = 12_000;

// A known prefix or a long random run is a key, and so may be what follows the
// word for one or stands before the host in an address.
const SECRET =
  /\b(?:sk|pk|rk|gh[opsu]|github_pat|xox[a-z]|AKIA|AIza|eyJ)[-_\w]{8,}|\b(?=\w*\d)(?=\w*[a-z])\w{32,}\b|\b(?:password|passwd|passphrase|passcode|secret|token|api[- _]?key|credential)s?(?:\s*(?:[:=]|(?:is|are)\b)|\s+(?:for|to|of|on|in)\s(?:[^.!?\n]|\.(?=\w)){1,40}?\s(?:is|are)\b)|\blogins?\s*(?:[:=]|(?:is|are)\s+\S+\s*[/:])|:\/\/[^\s/@]*:[^\s/@]+@/i;

export const mayHoldSecret = (text: string): boolean => SECRET.test(text);

const LEAD = /^(?:(?:ok(?:ay)?|so|and|also|then|but|please|now|yeah|yes|well|bro|hey)[\s,]+)+/i;
const WISH =
  /^(?:(?:i|we)(?:'d| would)? (?:want|need|have|like|still need|still have) to|(?:i|we)(?:'ll| will| can| should| could)|let'?s)\s+/i;
const PUT_OFF =
  /[\s,]+(?:(?:for |some ?time |a bit |much )?later(?: on)?|next|afterwards|another time|some other time|at some point|eventually|some ?day|after (?:this|that)|in (?:a|the next|another) (?:follow-?up|pr|chat|session))[.!]*$/i;

const USER_RULES: readonly { kind: SuggestedTaskKind; pattern: RegExp }[] = [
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

const LATER = String.raw`(?:for (?:now|later)|(?:for|to|as|in) an? (?:later |separate |small )?(?:follow-?up|pr|change|pass)|undone|out for now)`;
const AGENT_RULES: readonly { kind: SuggestedTaskKind; pattern: RegExp }[] = [
  {
    kind: 'deferred',
    pattern: new RegExp(
      `^(?:i |i've |i have |we )?(?:left|deferred|postponed|skipped|parked) (.+?) ${LATER}\\b`,
      'i',
    ),
  },
  {
    kind: 'deferred',
    pattern: new RegExp(
      `^(.+?) (?:is|are|was|were) (?:deferred|postponed|parked|left ${LATER})\\b`,
      'i',
    ),
  },
  {
    kind: 'deferred',
    pattern:
      /^(.+?) (?:is|are|remains?) (?:still )?(?:not (?:yet )?(?:done|implemented|built|wired up|started|finished)(?: yet)?|to do|undone)\b/i,
  },
  {
    kind: 'promise',
    pattern:
      /^(?:i'll|i will) (.+?) (?:next|later|in a (?:later |separate )?(?:follow-?up|pr))[.!]*$/i,
  },
  { kind: 'blocker', pattern: /^(.+?) (?:is|are) (?:still )?blocked (?:on|by) .+$/i },
];
const AGENT_LIST =
  /^(?:not (?:done|built|implemented)(?: yet)?|left (?:out|undone|for later)|deferred|still (?:open|to do)|to-?do|follow-?ups?)\s*:\s*(.*)$/i;

/** The unfinished work a message states, if it states any. */
export function saidTasks(author: 'user' | 'agent', text: string): SaidTask[] {
  if (author === 'user' && text.length > LONGEST_TYPED) return [];
  const lines = ownLines(text.slice(-LONGEST_CLOSING));
  const found: SaidTask[] = [];
  lines.forEach((line, index) => {
    if (author === 'agent') found.push(...listed(lines, index));
    for (const sentence of sentencesOf(line)) {
      const task = author === 'user' ? userTask(sentence) : ruled(AGENT_RULES, sentence);
      if (task && (author === 'user' || isName(task.subject))) found.push(task);
    }
  });
  return found;
}

function userTask(sentence: string): SaidTask | undefined {
  const words = sentence.replace(LEAD, '');
  if (words.endsWith('?')) return undefined;
  const ruledTask = ruled(USER_RULES, words, sentence);
  if (ruledTask) return ruledTask;
  if (!PUT_OFF.test(words)) return undefined;
  const subject = words.replace(PUT_OFF, '').replace(WISH, '');
  return startsWithVerb(subject) ? said('deferred', subject, sentence) : undefined;
}

function ruled(
  rules: readonly { kind: SuggestedTaskKind; pattern: RegExp }[],
  words: string,
  quote = words,
): SaidTask | undefined {
  for (const { kind, pattern } of rules) {
    const subject = pattern.exec(words)?.[1];
    if (subject) return said(kind, subject, quote);
  }
  return undefined;
}

// "Not done: a, b" on one line, or the label with its items as bullets below.
function listed(lines: readonly string[], index: number): SaidTask[] {
  const inline = AGENT_LIST.exec(plain(lines[index]))?.[1];
  if (inline === undefined) return [];
  if (inline) return listItem(inline, plain(lines[index]));
  const items: SaidTask[] = [];
  for (const line of lines.slice(index + 1, index + 6)) {
    if (!/^\s*(?:[-*•]|\d+[.)])\s/.test(line)) break;
    items.push(...listItem(plain(line), plain(line)));
  }
  return items;
}

/** An item often names the work and then explains it: "Retry button: it still needs…". */
function listItem(item: string, quote: string): SaidTask[] {
  const label = /^(.+?)(?::| [—–-]) /.exec(item)?.[1] ?? sentencesOf(item).at(0) ?? '';
  const task = said('deferred', label, quote);
  return task && isName(task.subject) ? [task] : [];
}

const isName = (subject: string): boolean =>
  !CLAUSE.test(subject) &&
  !NOT_A_NAME.test(subject) &&
  subject.split(' ').length <= LONGEST_NAME_WORDS;

function said(kind: SuggestedTaskKind, raw: string, quote: string): SaidTask | undefined {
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
