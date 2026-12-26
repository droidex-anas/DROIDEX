import { ExternalLink, Monitor } from '@droidex/icons';
import type { BotDecisionChoice, BotDecisionView, BotSnapshot } from '@droidex/protocol';
import { PR_STATE_BADGE } from '../../../features/pull-requests/lib/prStateBadge';
import { shortSha } from '../../../features/pull-requests/lib/prTimeline';
import { MEANING } from '../../../lib/computerUseLevels';
import { openExternal } from '../../../lib/onboarding';
import { Badge } from '../../ui/Badge';
import { Button } from '../../ui/Button';
import { accountName } from '../accounts';
import { BotGlyph } from '../BotGlyph';
import { lookOf, nameOf } from '../botView';
import { BotCard, BotCardActions, BotCardBody, BotCardHeader, HarnessMark } from '../kit/BotCard';
import { ApprovalCard, type ApprovalAnswer } from '../kit/DecisionCards';
import { settle } from './act';
import { BotTag } from './BotTag';
import { ChoiceBlock } from './ChoiceBlock';
import { useJobDetail } from './jobs';

type SubjectOf<K extends BotDecisionView['subject']['kind']> = Extract<
  BotDecisionView['subject'],
  { kind: K }
>;
type Gate = NonNullable<BotDecisionView['gate']>;

const GATE_TITLE: Record<Gate, string> = {
  'merge-to-main': 'Merge into the default branch',
  deploy: 'Deploy',
  delete: 'Delete',
  spend: 'Spend',
  'send-outside': 'Send outside',
  'change-goal': 'Change the goal',
};

/** Something the bot needs from you: a question to answer or a step to allow. */
export function DecisionItem({
  decision,
  snapshot,
  answering,
  ...placement
}: {
  decision: BotDecisionView;
  snapshot: BotSnapshot;
  /** The newest open one takes the number keys. */
  answering: boolean;
  first: boolean;
  last: boolean;
  arriving: boolean;
}) {
  const { subject } = decision;
  if (subject.kind === 'user-choice')
    return (
      <ChoiceBlock decision={decision} subject={subject} answering={answering} {...placement} />
    );
  if (subject.kind === 'merge') return <MergeCard decision={decision} subject={subject} />;

  const from = <Asker chat={subject.chat} jobId={decision.commitmentId} snapshot={snapshot} />;
  // Your yes came too late to be used.
  const state = decision.result === 'refused' ? 'stale' : decision.state;
  const title = decision.gate ? GATE_TITLE[decision.gate] : 'Run a command';
  switch (subject.kind) {
    case 'native-permission':
      return (
        <ApprovalCard
          request={{
            title,
            action: subject.reason ?? 'This needs your OK before it runs.',
            command: subject.target,
            state,
          }}
          from={from}
          answers={answersFor(decision)}
        />
      );
    case 'gate-request':
      return (
        <ApprovalCard
          request={{
            title,
            action: subject.action,
            command: subject.command,
            reason: subject.reason,
            state,
          }}
          from={from}
          answers={answersFor(decision)}
        />
      );
    case 'app-use': {
      const [step, ...typed] = subject.does.split('\n');
      return (
        <ApprovalCard
          icon={Monitor}
          request={{
            title: subject.app.name,
            action: step,
            command: typed.join('\n') || undefined,
            reason: appReason(subject),
            state,
          }}
          from={from}
          answers={appAnswers(decision, subject)}
        />
      );
    }
  }
}

/** Who wants it: an agent with the job it is on, or the bot itself. */
function Asker({
  chat,
  jobId,
  snapshot,
}: {
  chat: string;
  jobId: string | undefined;
  snapshot: BotSnapshot;
}) {
  const detail = useJobDetail(jobId ?? '', jobId !== undefined);
  if (!jobId)
    return (
      <>
        <BotGlyph look={lookOf(snapshot)} />
        {nameOf(snapshot)} asks
      </>
    );
  const agent = detail?.children.find((child) => child.chat === chat)?.login;
  const job = snapshot.activity.find(({ commitmentId }) => commitmentId === jobId);
  return (
    <>
      {agent && <HarnessMark provider={agent.provider} />}
      <span className="min-w-0">
        {agent ? `${accountName(snapshot.customize, agent)} asks, for ` : 'For '}
        <BotTag link={{ kind: 'job', id: jobId }}>{job?.title ?? 'a job'}</BotTag>
      </span>
    </>
  );
}

function answer(
  decision: BotDecisionView,
  label: string,
  variant: ApprovalAnswer['variant'],
  kind: Exclude<BotDecisionChoice['kind'], 'option' | 'answer'>,
): ApprovalAnswer {
  return {
    label,
    variant,
    onPick: () => {
      void settle(decision, { kind });
    },
  };
}

const canAnswer = ({ awaitsUser, state }: BotDecisionView) => awaitsUser || state === 'settling';

const laterFor = (decision: BotDecisionView): ApprovalAnswer[] =>
  decision.state === 'deferred' ? [] : [answer(decision, 'Later', 'ghost', 'later')];

function answersFor(decision: BotDecisionView): ApprovalAnswer[] {
  if (!canAnswer(decision)) return [];
  return [
    answer(decision, 'Approve', 'success', 'approve'),
    answer(decision, 'Deny', 'danger', 'deny'),
    ...laterFor(decision),
  ];
}

function appAnswers(decision: BotDecisionView, { access }: SubjectOf<'app-use'>): ApprovalAnswer[] {
  if (!canAnswer(decision)) return [];
  const no = answer(decision, 'Don’t allow', 'danger', 'deny');
  // It asks for the level itself, so its one yes already lasts.
  if (access) return [answer(decision, 'Allow', 'success', 'approve'), no, ...laterFor(decision)];
  return [
    answer(decision, 'Allow once', 'success', 'approve'),
    answer(decision, 'Always allow', 'secondary', 'always'),
    no,
    ...laterFor(decision),
  ];
}

/** What a lasting yes covers, since it counts for every chat and not only the bot's. */
function appReason({ app, access }: SubjectOf<'app-use'>): string {
  const lasting = `${access ? 'Allow' : 'Always allow'} counts in every chat: ${MEANING[app.level].toLowerCase()}.`;
  return access?.reason ? `“${access.reason}”\n${lasting}` : lasting;
}

function mergeOutcome({ state, result }: BotDecisionView): string {
  if (result === 'merged') return 'Merged';
  if (result === 'merge-unconfirmed') return 'Check it on GitHub';
  if (result === 'not-merged' || state === 'denied') return 'Not merged';
  return state === 'approved' ? 'Approved' : 'Out of date';
}

/** A pull request that is ready. Merging it is always yours, with your own GitHub sign-in. */
function MergeCard({
  decision,
  subject,
}: {
  decision: BotDecisionView;
  subject: SubjectOf<'merge'>;
}) {
  const merged = decision.result === 'merged';
  const { icon: Icon, tone } = PR_STATE_BADGE[merged ? 'merged' : 'open'];
  const settling = decision.state === 'settling';
  return (
    <BotCard label={`Merge pull request ${String(subject.number)}`}>
      <BotCardHeader
        icon={
          <Icon
            className={`size-icon-md shrink-0 ${merged ? 'text-accent' : 'text-success'}`}
            aria-hidden="true"
          />
        }
        title={<span className="tabular-nums">#{subject.number}</span>}
        meta={<span className="shrink-0 text-body text-muted">into {subject.base}</span>}
      />
      <BotCardBody>
        <p className="text-pretty text-prose font-medium text-primary">{subject.title}</p>
        <p className="mt-1 text-body text-muted">At commit {shortSha(subject.head)}</p>
      </BotCardBody>
      <BotCardActions>
        {canAnswer(decision) ? (
          <>
            <Button
              variant="success"
              loading={settling}
              onClick={() => {
                void settle(decision, { kind: 'approve' });
              }}
            >
              Merge into {subject.base}
            </Button>
            <Button
              disabled={settling}
              onClick={() => {
                void settle(decision, { kind: 'deny' });
              }}
            >
              Don’t merge
            </Button>
            {laterFor(decision).map(({ label, variant, onPick }) => (
              <Button key={label} variant={variant} disabled={settling} onClick={onPick}>
                {label}
              </Button>
            ))}
          </>
        ) : (
          <Badge tone={merged ? tone : 'neutral'}>{mergeOutcome(decision)}</Badge>
        )}
        <Button
          variant="ghost"
          icon={ExternalLink}
          aria-label="Open it on GitHub"
          className="ml-auto"
          onClick={() => {
            void openExternal(subject.pr);
          }}
        />
      </BotCardActions>
    </BotCard>
  );
}
