import { canonicalPrUrl } from '@droidex/protocol';
import { whatItSaid, type GhRunner } from '../pullRequests/prSnapshot.js';

export interface PrReplyInput {
  threadId: string;
  body: string;
  resolve?: boolean;
}

const THREAD_PR = `query($id:ID!){
 node(id:$id){... on PullRequestReviewThread{pullRequest{url}}}}`;
const REPLY = `mutation($id:ID!,$body:String!){
 addPullRequestReviewThreadReply(input:{pullRequestReviewThreadId:$id,body:$body}){clientMutationId}}`;
const RESOLVE = `mutation($id:ID!){resolveReviewThread(input:{threadId:$id}){clientMutationId}}`;

/**
 * Answers in a review thread of the pull request. A writer does the rest of its
 * Git work in its own shell, where a GraphQL mutation like these waits on the user.
 */
export async function replyInThread(
  gh: GhRunner,
  pr: string,
  { body, threadId, resolve }: PrReplyInput,
  requireCurrent: () => void,
): Promise<void> {
  const run = async (query: string, ...more: string[]) => {
    const target = ['api', 'graphql', '--hostname', new URL(pr).hostname, '-f', `id=${threadId}`];
    try {
      return await gh([...target, '-f', `query=${query}`, ...more]);
    } catch (error) {
      throw new Error(whatItSaid(error));
    }
  };
  const on = (await run(THREAD_PR, '--jq', '.data.node.pullRequest.url // ""')).trim();
  if (!on || canonicalPrUrl(on) !== pr)
    throw new Error('That is not a review thread of your pull request.');
  requireCurrent();
  await run(REPLY, '-f', `body=${body}`);
  if (!resolve) return;
  requireCurrent();
  await run(RESOLVE);
}
