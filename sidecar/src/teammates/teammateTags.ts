/** What the page writes before a message that tags teammates (src/lib/appTools.ts). */
const REQUEST = /^(?:Message for the teammate \S+ \([^)]*\)\.\s*)+/;
/** One tag with what joins it to the next, or parts it from the words after it. */
const LEADING_TAG = /^@([\p{L}\p{N}_-]{1,40})(?:[\s,:&–—-]+(?:(?:and|&)\s+(?=@))?|$)/u;

/** A name as an agent wrote it, for comparing. */
export const teammateKey = (name: string): string => name.trim().replace(/^@/, '').toLowerCase();

/** Whether a message to this name is for Bot, which no teammate can be called. */
export const isBotName = (name: string): boolean => teammateKey(name) === 'bot';

export function stripTeammateRequestPrefix(text: string): string {
  return text.trim().replace(REQUEST, '').trimStart();
}

/** A name for what was written to teammates: the words without the tags before them, if those can stand alone. */
export function stripLeadingTeammateTags(
  text: string,
  isTeammate: (name: string) => boolean,
): string {
  const typed = stripTeammateRequestPrefix(text) || text.trim();
  let rest = typed;
  for (;;) {
    const tag = LEADING_TAG.exec(rest);
    if (!tag || !isTeammate(tag[1])) break;
    rest = rest.slice(tag[0].length);
  }
  return /[\p{L}\p{N}]/u.test(rest) && !/^and\b/i.test(rest) ? rest : typed;
}
