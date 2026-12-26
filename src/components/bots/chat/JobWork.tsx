import { useState } from 'react';
import type { BotActivityDetail, BotActivityRow, BotSnapshot } from '@droidex/protocol';
import { PR_STATE_BADGE } from '../../../features/pull-requests/lib/prStateBadge';
import { openExternal } from '../../../lib/onboarding';
import { Collapse } from '../../ui/Collapse';
import { BotCardRow, Tile } from '../kit/BotCard';
import { CHECK_STATUS, StatusIcon } from '../kit/status';
import { AgentRow, LIVE } from '../kit/WorkCards';
import { showPage } from './botUi';
import { JobPart } from './JobPart';
import { ShowEarlier } from './JobStory';
import { agentOf, agentState, pullRequestNumber } from './jobs';

interface JobWorkProps {
  job: BotActivityRow;
  detail: BotActivityDetail;
  snapshot: BotSnapshot;
}

type Child = BotActivityDetail['children'][number];
type PullRequest = BotActivityDetail['pullRequests'][number];

const isOnIt = (child: Child) => LIVE.has(agentState(child));
const isOpen = ({ state }: PullRequest) => state === 'open';

/** Whether anyone is on the job now or lined up for it, or a pull request of it is open. */
export const hasWork = ({ children, planned = [], pullRequests }: BotActivityDetail) =>
  children.some(isOnIt) || planned.length > 0 || pullRequests.some(isOpen);

/** The agents on a job now, newest first, those lined up for it and its open pull requests. */
export function JobWork({ job, detail, snapshot }: JobWorkProps) {
  return (
    <>
      {detail.children
        .filter(isOnIt)
        .reverse()
        .map((child) => (
          <JobAgentRow key={child.chat} child={child} job={job} snapshot={snapshot} />
        ))}
      {detail.planned?.map(({ chat, title, after }) => (
        <BotCardRow
          key={chat}
          leading={
            <Tile>
              <StatusIcon status="todo" labelled />
            </Tile>
          }
          title={title}
          detail={startsAfter(after, detail)}
          muted
        />
      ))}
      {detail.pullRequests.filter(isOpen).map((pr) => (
        <PullRequestRow key={pr.url} pr={pr} />
      ))}
    </>
  );
}

const SHOWN_AT_FIRST = 3;

/** The pull requests no longer open and the agents that are through, newest first. */
export function JobPastWork({ job, detail, snapshot }: JobWorkProps) {
  const [all, setAll] = useState(false);
  const rows = [
    ...detail.pullRequests
      .filter((pr) => !isOpen(pr))
      .reverse()
      .map((pr) => <PullRequestRow key={pr.url} pr={pr} />),
    ...detail.children
      .filter((child) => !isOnIt(child))
      .reverse()
      .map((child) => <JobAgentRow key={child.chat} child={child} job={job} snapshot={snapshot} />),
  ];
  const earlier = rows.slice(SHOWN_AT_FIRST);
  if (rows.length === 0) return null;
  return (
    <JobPart title="Finished">
      {rows.slice(0, SHOWN_AT_FIRST)}
      {earlier.length > 0 && (
        <>
          <Collapse open={all}>{earlier}</Collapse>
          <div className="px-5 pt-1">
            <ShowEarlier
              count={earlier.length}
              open={all}
              onToggle={() => {
                setAll(!all);
              }}
            />
          </div>
        </>
      )}
    </JobPart>
  );
}

function JobAgentRow({ child, job, snapshot }: Omit<JobWorkProps, 'detail'> & { child: Child }) {
  return (
    <AgentRow
      agent={agentOf(child, job, snapshot)}
      onOpen={() => {
        showPage({ kind: 'agent', id: job.commitmentId, chat: child.chat });
      }}
    />
  );
}

/** What an agent lined up still waits for, by the titles of the others' work. */
function startsAfter(after: readonly string[], { children, planned = [] }: BotActivityDetail) {
  const titles = [...children, ...planned].flatMap(({ chat, title }) =>
    after.includes(chat) ? title : [],
  );
  if (titles.length === 0) return 'Starts next';
  return `After ${new Intl.ListFormat('en', { type: 'conjunction' }).format(titles)}`;
}

const PR_WORD = { open: 'Open', merged: 'Merged', closed: 'Closed', unknown: 'Not followed' };

function PullRequestRow({ pr }: { pr: PullRequest }) {
  const { icon: Icon } = PR_STATE_BADGE[pr.state === 'unknown' ? 'open' : pr.state];
  return (
    <BotCardRow
      leading={
        <Tile>
          <Icon className="size-icon-md" aria-hidden="true" />
        </Tile>
      }
      title={`Pull request ${pullRequestNumber(pr.url)}`}
      detail={PR_WORD[pr.state]}
      trailing={pr.state === 'open' && <StatusIcon status={CHECK_STATUS[pr.ci]} />}
      onOpen={() => {
        void openExternal(pr.url);
      }}
      opensOutside
    />
  );
}
