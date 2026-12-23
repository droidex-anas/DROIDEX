// Every bot component in every state, on one page, with live parts live: the
// place to judge the set, and to copy from when the bot learns to show more.

import { useState, type ReactNode } from 'react';
import { ArrowLeft, Memory, Moon } from '@droidex/icons';
import type { BotMood } from '@droidex/protocol';
import { Button } from '../../ui/Button';
import { Page, PageHeader } from '../../ui/Page';
import { SectionHeader } from '../../ui/SectionHeader';
import { SegmentedControl } from '../../ui/SegmentedControl';
import { BotAvatar } from '../BotAvatar';
import { reactBot } from '../botReactions';
import { MOOD_LABEL } from '../moodLabels';
import { setBotUi } from '../chat/botUi';
import { CURATED_LOOKS } from '../chat/curatedLooks';
import type { AccountUsage } from '../accounts';
import { UsageList } from '../UsageList';
import { BotCard } from './BotCard';
import { BotJobCard } from './BotJobCard';
import { BeforeAfterCard, BrowserAway, BrowserCard } from './BrowserCards';
import type {
  ApprovalRequest,
  BotBrowser,
  BotChild,
  BotPullRequest,
  StartPolicy,
} from './contract';
import { ApprovalCard, MemoryCard, PullRequestCard, SuggestionCard } from './DecisionCards';
import { DelegationCard, type PlanState } from './DelegationCard';
import {
  BotListRow,
  BotNotification,
  ConnectionsCard,
  GoalCard,
  ThreadNote,
  type ConnectionState,
} from './OverviewCards';
import { SAMPLE_AGENTS, SAMPLE_BOTS, SAMPLE_PLAN } from './sampleBots';
import { SamplePage, type SamplePageState } from './SamplePage';
import { SuggestionsCard, type TaskSuggestion } from './SuggestionsCard';
import { MoodMark } from './MoodMark';
import { AgentTalkCard, StatusCard, TeamCard } from './WorkCards';

const BOT = { name: 'Bot', look: CURATED_LOOKS[0] };
const [RELEASE, REVIEW, TRIAGE] = SAMPLE_BOTS;
const nothing = () => undefined;

const SAMPLE_USAGE: AccountUsage[] = [
  {
    id: 'claude',
    provider: 'claude',
    label: 'Claude Code',
    pools: [{ login: { provider: 'claude' }, state: 'below', usedPercent: 42 }],
  },
  {
    id: 'codex',
    provider: 'codex',
    label: 'Codex',
    pools: [{ login: { provider: 'codex' }, state: 'at-line', usedPercent: 81 }],
  },
  {
    id: 'opencode',
    provider: 'opencode',
    label: 'OpenCode',
    pools: [{ login: { provider: 'opencode' }, state: 'unmetered' }],
  },
];

const SUGGESTED: TaskSuggestion[] = [
  {
    id: 'fix',
    text: 'Fix the flaky login tests',
    reason: 'Failed in 6 of the last 40 runs',
    app: 'github',
  },
  {
    id: 'browse',
    text: 'Try the new sign-up page',
    reason: 'Changed in #902 and not tried yet',
    app: 'vercel',
  },
];

export default function BotGallery() {
  return (
    <Page measure="wide">
      <PageHeader
        title="Bot components"
        description="Every card, state and face the bot uses. Press things: they work."
        actions={
          <Button
            icon={ArrowLeft}
            onClick={() => {
              setBotUi({ gallery: false });
            }}
          >
            Back to the chat
          </Button>
        }
      />
      <div className="flex flex-col gap-12 pb-10">
        <Faces />
        <Section title="Asking you" description="The bot proposes, you decide.">
          <Suggestions />
          <Plan />
          <Approvals />
          <Memories />
          <Suggestion />
        </Section>
        <Section title="At work" description="Live lines shimmer and roll as each step changes.">
          <Team />
          <AgentTalkCard
            provider="codex"
            task="Fix the token clock"
            bot={{ ...BOT, mood: 'idle' }}
            turns={[
              {
                id: '1',
                from: 'agent',
                text: 'Tokens last an hour in the test, 30 minutes in the docs. Which one?',
              },
              { id: '2', from: 'bot', text: '30 minutes. It changed last week in #884.' },
              { id: '3', from: 'agent', text: 'Updated the test. 48 tests pass.' },
            ]}
          />
          <StatusCard
            title="1.7.17 from main"
            lines={[
              { label: 'Changelog', note: 'Drafted', status: 'done' },
              { label: 'macOS build', note: 'Signing', status: 'running' },
              { label: 'Release notes', note: 'Needs you', status: 'needs-you' },
              { label: 'Windows build', note: 'Failed', status: 'failed' },
              { label: 'Publish', status: 'todo' },
            ]}
          />
          <Goal />
        </Section>
        <Section title="Merging" description="Checks land one by one. Merge is always yours.">
          <Merge />
          <PullRequestCard pr={FAILED_PR} onMerge={nothing} onOpen={nothing} />
        </Section>
        <BrowserStates />
        <Section title="Setup and limits">
          <Connections />
          <BotCard label="Usage">
            <UsageList usage={SAMPLE_USAGE} />
          </BotCard>
        </Section>
        <Section title="Around the app">
          <div className="flex flex-col items-start gap-4">
            <BotNotification
              {...BOT}
              mood="needs_you"
              text="Both builds are signed. Want me to publish 1.7.17?"
              onOpen={nothing}
            />
            <ThreadNote icon={Memory}>Saved to memory</ThreadNote>
            <ThreadNote icon={Moon}>Quiet until 8 AM</ThreadNote>
          </div>
        </Section>
        <Section title="With more bots" description="For later. Today there is one.">
          <div className="flex w-full max-w-xl flex-col gap-1">
            <BotListRow
              name={RELEASE.name}
              look={RELEASE.look}
              mood="needs_you"
              preview="The notes are ready for you"
              time="2:14 PM"
              active
              onOpen={nothing}
            />
            <BotListRow
              name={REVIEW.name}
              look={REVIEW.look}
              mood="working"
              preview="Reading #915"
              time="1:58 PM"
              onOpen={nothing}
            />
            <BotListRow
              name={TRIAGE.name}
              look={TRIAGE.look}
              mood="asleep"
              preview="Quiet night. Nothing new."
              time="8:02 AM"
              onOpen={nothing}
            />
          </div>
          {[RELEASE, REVIEW].map((job) => (
            <div key={job.id} className="w-full max-w-72">
              <BotJobCard {...job} onPick={nothing} />
            </div>
          ))}
        </Section>
      </div>
    </Page>
  );
}

function Section({
  title,
  description,
  children,
}: {
  title: string;
  description?: string;
  children: ReactNode;
}) {
  return (
    <section>
      <SectionHeader title={title} description={description} />
      <div className="mt-4 bot-columns items-start gap-6">{children}</div>
    </section>
  );
}

const MOODS: BotMood[] = [
  'idle',
  'thinking',
  'working',
  'stuck',
  'needs_you',
  'waiting',
  'done',
  'scouting',
  'asleep',
];

function Faces() {
  return (
    <section>
      <SectionHeader title="Faces" description="The face always says what it is doing." />
      <ul className="mt-4 bot-columns-xs gap-x-3 gap-y-6">
        {MOODS.map((mood, index) => (
          <li key={mood} className="flex flex-col items-center gap-2">
            <button
              type="button"
              aria-label={MOOD_LABEL[mood]}
              onClick={() => {
                reactBot(`gallery-${mood}`, { kind: 'hop' });
              }}
              className="rounded-full"
            >
              <BotAvatar
                look={CURATED_LOOKS[index % CURATED_LOOKS.length]}
                mood={mood}
                size={64}
                botId={`gallery-${mood}`}
                interactive
              />
            </button>
            <span className="flex items-center gap-2 text-body text-secondary">
              {MOOD_LABEL[mood]}
              <MoodMark mood={mood} />
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Suggestions() {
  const [suggestions, setSuggestions] = useState(SUGGESTED);
  const drop = (id: string) => {
    setSuggestions((current) => current.filter((other) => other.id !== id));
  };
  return (
    <SuggestionsCard
      suggestions={suggestions}
      onPick={({ id }) => {
        drop(id);
      }}
      onDismiss={drop}
    />
  );
}

function Plan() {
  const [jobs, setJobs] = useState(SAMPLE_PLAN);
  const [policy, setPolicy] = useState<StartPolicy>('ask');
  const [state, setState] = useState<PlanState>('open');
  return (
    <DelegationCard
      jobs={jobs}
      agents={SAMPLE_AGENTS}
      policy={policy}
      state={state}
      onChange={(job) => {
        setJobs((current) => current.map((other) => (other.id === job.id ? job : other)));
      }}
      onPolicy={setPolicy}
      onStart={() => {
        setState('started');
      }}
      onDismiss={() => {
        setState('declined');
      }}
    />
  );
}

function Approvals() {
  const [requests, setRequests] = useState<ApprovalRequest[]>([
    {
      title: 'Deploy',
      action: 'Publish 1.7.17 to everyone',
      command: 'gh release edit v1.7.17 --draft=false',
      state: 'open',
    },
    { title: 'Spend', action: 'Renew fernway.dev for a year, $12', state: 'open' },
  ]);
  const settle = (title: string, state: ApprovalRequest['state']) => () => {
    setRequests((current) =>
      current.map((request) => (request.title === title ? { ...request, state } : request)),
    );
  };
  return (
    <div className="flex flex-col gap-5">
      {requests.map((request) => (
        <ApprovalCard
          key={request.title}
          request={request}
          answers={
            request.state === 'open' || request.state === 'deferred'
              ? [
                  {
                    label: 'Approve',
                    variant: 'success',
                    onPick: settle(request.title, 'approved'),
                  },
                  { label: 'Deny', variant: 'danger', onPick: settle(request.title, 'denied') },
                  { label: 'Later', variant: 'ghost', onPick: settle(request.title, 'deferred') },
                ]
              : []
          }
        />
      ))}
    </div>
  );
}

function Memories() {
  const [saved, setSaved] = useState(false);
  return (
    <MemoryCard
      text="Hold Friday releases until Monday morning."
      saved={saved}
      onSave={() => {
        setSaved(true);
      }}
      onDismiss={nothing}
      onUndo={() => {
        setSaved(false);
      }}
    />
  );
}

function Suggestion() {
  const [accepted, setAccepted] = useState(false);
  return (
    <SuggestionCard
      bot={BOT}
      text="You close every crash from old versions. Want me to do that for you?"
      action="Yes, do it"
      accepted={accepted}
      onAccept={() => {
        setAccepted(true);
      }}
      onDismiss={nothing}
    />
  );
}

function Team() {
  const [agents, setAgents] = useState<BotChild[]>([
    {
      chat: '1',
      role: 'writer',
      provider: 'codex',
      modelName: 'GPT-6.2 Sol',
      reasoningEffort: 'high',
      state: 'running',
      title: 'Fix the token clock',
      now: 'Running 48 tests',
    },
    {
      chat: '2',
      role: 'reader',
      provider: 'claude',
      modelName: 'Sonnet 5.6',
      reasoningEffort: 'medium',
      state: 'running',
      title: 'Find why they fail',
      now: 'Comparing the failures',
    },
    {
      chat: '3',
      role: 'writer',
      provider: 'droid',
      modelName: 'Droid Core',
      state: 'idle',
      title: 'Update the changelog',
    },
  ]);
  return (
    <TeamCard
      agents={agents}
      onStop={(chat) => {
        setAgents((current) =>
          current.map((agent) => (agent.chat === chat ? { ...agent, state: 'stopped' } : agent)),
        );
      }}
    />
  );
}

function Goal() {
  const [paused, setPaused] = useState(false);
  return (
    <GoalCard
      title="Ship 1.7.17"
      status={paused ? 'paused' : 'needs-user'}
      criteria={[
        { id: '1', text: 'Both builds are signed', state: 'verified', fact: 'CI run 4182' },
        { id: '2', text: 'No new crashes in a day', state: 'stale', fact: 'Checked 9 hours ago' },
        { id: '3', text: 'Notes are published', state: 'missing' },
      ]}
      blocker="The notes need your yes before I publish."
      onPause={() => {
        setPaused(true);
      }}
      onResume={() => {
        setPaused(false);
      }}
      onCancel={nothing}
    />
  );
}

const GREEN_PR: BotPullRequest = {
  number: 911,
  title: 'Fix the token clock',
  base: 'main',
  state: 'open',
  checks: ['Typecheck', 'Unit tests', 'macOS build', 'Windows build'].map((name) => ({
    name,
    state: 'passed',
  })),
};

const FAILED_PR: BotPullRequest = {
  number: 915,
  title: 'Move the composer to the new field',
  base: 'main',
  state: 'open',
  checks: [
    { name: 'Typecheck', state: 'passed' },
    { name: 'Unit tests', state: 'failed' },
    { name: 'macOS build', state: 'pending' },
    { name: 'Windows build', state: 'pending' },
  ],
};

function Merge() {
  const [merging, setMerging] = useState(false);
  const [merged, setMerged] = useState(false);
  return (
    <PullRequestCard
      pr={merged ? { ...GREEN_PR, state: 'merged' } : GREEN_PR}
      fixes={[{ text: 'Rename t to token', by: 'Codex' }]}
      merging={merging}
      onMerge={() => {
        setMerging(true);
        setTimeout(() => {
          setMerging(false);
          setMerged(true);
        }, 1300);
      }}
      onOpen={nothing}
    />
  );
}

function Connections() {
  const [github, setGithub] = useState<ConnectionState>('off');
  return (
    <ConnectionsCard
      apps={[
        { app: 'linear', state: 'connected' },
        { app: 'github', state: github },
        { app: 'sentry', state: 'off' },
      ]}
      onConnect={() => {
        setGithub('connecting');
        setTimeout(() => {
          setGithub('connected');
        }, 900);
      }}
    />
  );
}

type BrowserMood = BotBrowser['mood'];

const BROWSER_STATES: Record<
  BrowserMood,
  { step: string; cursor: BotBrowser['cursor']; page: SamplePageState }
> = {
  thinking: { step: 'Opening the page', cursor: null, page: { at: 'loading', fixed: false } },
  working: {
    step: 'Filling in a test account',
    cursor: { x: 42, y: 42 },
    page: { at: 'form', fixed: false },
  },
  stuck: {
    step: 'The button runs off the page',
    cursor: { x: 92, y: 75 },
    page: { at: 'filled', fixed: false },
  },
  needs_you: {
    step: 'It wants the code from your email',
    cursor: null,
    page: { at: 'code', fixed: true },
  },
  done: { step: 'Signed up', cursor: null, page: { at: 'welcome', fixed: true } },
};

const BROWSER_MOODS = (Object.keys(BROWSER_STATES) as BrowserMood[]).map((mood) => {
  const word = MOOD_LABEL[mood];
  return { value: mood, label: word.charAt(0).toUpperCase() + word.slice(1) };
});

function BrowserStates() {
  const [mood, setMood] = useState<BrowserMood>('working');
  const [control, setControl] = useState<BotBrowser['control']>('bot');
  const [beside, setBeside] = useState(false);
  const { step, cursor, page } = BROWSER_STATES[mood];
  const browser: BotBrowser = {
    url: 'https://preview.fernway.test/signup',
    mood,
    steps: ['Opening the page', step],
    cursor,
    control,
  };
  return (
    <section>
      <SectionHeader
        title="In its browser"
        description="Watch it work, take over any time, and see the proof as a picture."
      />
      <SegmentedControl
        label="Browser state"
        options={BROWSER_MOODS}
        value={mood}
        onChange={(next) => {
          setMood(next);
          setControl('bot');
        }}
        className="mt-4"
      />
      <div className="mt-4 bot-columns items-start gap-6">
        <BrowserCard
          browser={browser}
          look={BOT.look}
          page={<SamplePage page={page} />}
          beside={beside}
          onOpenBeside={() => {
            setBeside(!beside);
          }}
          onTakeOver={() => {
            setControl('you');
          }}
          onHandBack={() => {
            setControl('bot');
          }}
        />
        <BrowserAway
          name={BOT.name}
          browser={browser}
          look={BOT.look}
          page={<SamplePage page={page} />}
          onOpen={nothing}
        />
        <BeforeAfterCard
          title="The button fits now, and sign-up works"
          before={<SamplePage page={{ at: 'filled', fixed: false }} />}
          after={<SamplePage page={{ at: 'filled', fixed: true }} />}
        />
      </div>
    </section>
  );
}
