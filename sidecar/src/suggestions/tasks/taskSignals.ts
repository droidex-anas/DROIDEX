// A longer message is mostly material pasted in, which is not the user's ask.
export const LONGEST_TYPED = 1_500;

// A known prefix or a long random run is a key, and so may be what follows the
// word for one or stands before the host in an address. "The password plum42" gives one too, and so do
// `DB_PASSWORD=` and `"password":`.
const SECRET =
  /\b(?:sk|pk|rk|gh[opsu]|github_pat|xox[a-z]|AKIA|AIza|eyJ)[-_\w]{8,}|\b(?=\w*\d)(?=\w*[a-z])\w{32,}\b|\b(?:password|passwd|passphrase|passcode|secret|token|api[- _]?key|credential)s?(?:\s*(?:[:=]|(?:is|are)\b)|\s+(?:for|to|of|on|in)\s(?:[^.!?\n]|\.(?=\w)){1,40}?\s(?:is|are)\b)|\b(?:password|passwd|passphrase|passcode)s?\s+(?=[^\s\w]?\S*\d)\S{4,}|(?:password|passwd|passphrase|passcode|secret|token|credential|api[- _]?key|_pass|_key)s?["'`]?\s*[:=]|\blogins?\s*(?:[:=]|(?:is|are)\s+\S+\s*[/:])|:\/\/[^\s/@]*:[^\s/@]+@/i;

const KEY =
  /\b(?:(?:sk|pk|rk)[-_]|gh[opsu]_|github_pat_|xox[a-z]-|AKIA|AIza|eyJ)[-_\w]{8,}|:\/\/[^\s/@]*:[^\s/@]+@/;

/** Only what is a key by its shape: a brief about sign-in code talks of tokens all the time. */
export const holdsKey = (text: string): boolean => KEY.test(text);

export const mayHoldSecret = (text: string): boolean => SECRET.test(text);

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
