import { isOpenCommitment, type BotCommitment, type BotRecord } from './botStore.js';
import { childrenOf } from './commitments.js';

/** An issue as a full link or `owner/repo#12`. A bare `#12` is often only a mention. */
const ISSUE =
  /(?:\bgithub\.com\/|(?<![\w./-]))([\w.-]+)\/([\w.-]+)(?:\/issues\/|#)([1-9]\d*)(?!\w)/gi;

/** What Home does when an issue already has a fix. */
export const TAKEN =
  'Nothing was started. Tell the user who has it. Only if two fixes are wanted, start this again with alongside.';

/** The issues a commitment is about, as `owner/repo#12`. */
export function linkedIssues({ title, goal }: Pick<BotCommitment, 'title' | 'goal'>): string[] {
  const found = Array.from(`${title}\n${goal}`.matchAll(ISSUE), ([, owner, repo, number]) =>
    `${owner}/${repo}#${number}`.toLowerCase(),
  );
  return [...new Set(found)];
}

/** Who else already fixes an issue of this commitment, in words for Home. */
export function issueTaken(bot: Readonly<BotRecord>, item: BotCommitment): string | undefined {
  const issues = linkedIssues(item);
  if (issues.length === 0) return undefined;
  for (const other of bot.commitments) {
    if (other.commitmentId === item.commitmentId || !isOpenCommitment(other)) continue;
    const writer = childrenOf(bot, other.commitmentId).find(
      ({ child }) => child.kind === 'implement',
    )?.child;
    const issue = writer && linkedIssues(other).find((theirs) => issues.includes(theirs));
    if (issue)
      return `Child ${writer.appSessionId} (${writer.title}) already works on ${issue}, for ${other.commitmentId}. ${TAKEN}`;
  }
  return undefined;
}
