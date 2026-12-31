import { useState } from 'react';
import { Memory, Moon } from '@droidex/icons';
import type { BotLook, BotSnapshot } from '@droidex/protocol';
import { lookOf, nameOf } from '../components/bots/botView';
import { BotJobCard } from '../components/bots/kit/BotJobCard';
import {
  BeforeAfterCard,
  BrowserAway,
  BrowserCard,
  BrowserStage,
  type PageState,
} from '../components/bots/kit/BrowserCards';
import { BrowserWindow } from '../components/bots/kit/BrowserWindow';
import type {
  ApprovalRequest,
  BotBrowser,
  BotChild,
  BotPullRequest,
  StartPolicy,
} from '../components/bots/kit/contract';
import {
  ApprovalCard,
  MemoryCard,
  PullRequestCard,
  SuggestionCard,
} from '../components/bots/kit/DecisionCards';
import { DelegationCard, type PlanState } from '../components/bots/kit/DelegationCard';
import {
  BotListRow,
  BotNotification,
  ConnectionsCard,
  GoalCard,
  ThreadNote,
  type ConnectionState,
} from '../components/bots/kit/OverviewCards';
import { SuggestionsCard, type TaskSuggestion } from '../components/bots/kit/SuggestionsCard';
import { AgentTalkCard, StatusCard, TeamCard } from '../components/bots/kit/WorkCards';
import { MOOD_LABEL } from '../components/bots/moodLabels';
import { SegmentedControl } from '../components/ui/SegmentedControl';
import { SAMPLE_AGENTS, SAMPLE_BOTS, SAMPLE_PLAN } from './sampleBots';
import { SamplePage, type SamplePageState } from './SamplePage';
import { Section, Specimen } from './Specimen';
import { TeammateOffer } from './TeammateOffer';

const [RELEASE, REVIEW, TRIAGE] = SAMPLE_BOTS;
const nothing = () => undefined;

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

interface Who {
  name: string;
  look: BotLook;
}

export function CardsPage({ snapshot }: { snapshot: BotSnapshot }) {
  const who = { name: nameOf(snapshot), look: lookOf(snapshot) };
  return (
    <>
      <Section title="Asking you" description="The bot proposes, you decide.">
        <Specimen name="ApprovalCard" from="bots/kit/DecisionCards.tsx">
          <Approvals />
        </Specimen>
        <Specimen name="OfferCard" from="../features/teammates/OfferCard.tsx">
          <TeammateOffer />
        </Specimen>
        <Specimen name="DelegationCard" from="bots/kit/DelegationCard.tsx" unused>
          <Plan />
        </Specimen>
        <Specimen name="SuggestionsCard" from="bots/kit/SuggestionsCard.tsx" unused>
          <Suggestions />
        </Specimen>
        <Specimen name="SuggestionCard" from="bots/kit/DecisionCards.tsx" unused>
          <Suggestion who={who} />
        </Specimen>
        <Specimen name="MemoryCard" from="bots/kit/DecisionCards.tsx" unused>
          <Memories />
        </Specimen>
      </Section>
      <Section title="At work" description="Live lines shimmer and roll as each step changes.">
        <Specimen name="TeamCard" from="bots/kit/WorkCards.tsx" unused>
          <Team />
        </Specimen>
        <Specimen name="AgentTalkCard" from="bots/kit/WorkCards.tsx" unused>
          <AgentTalkCard
            provider="codex"
            task="Fix the token clock"
            bot={{ ...who, mood: 'idle' }}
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
        </Specimen>
        <Specimen name="StatusCard" from="bots/kit/WorkCards.tsx" unused>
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
        </Specimen>
        <Specimen name="GoalCard" from="bots/kit/OverviewCards.tsx" unused>
          <Goal />
        </Specimen>
      </Section>
      <Section title="Merging" description="Checks land one by one. Merge is always yours.">
        <Specimen name="PullRequestCard" from="bots/kit/DecisionCards.tsx, in the welcome">
          <Merge />
        </Specimen>
        <Specimen name="PullRequestCard" from="with a check that failed">
          <PullRequestCard pr={FAILED_PR} onMerge={nothing} onOpen={nothing} />
        </Specimen>
      </Section>
      <BrowserStates who={who} />
      <Section title="Around the app">
        <Specimen name="ConnectionsCard" from="bots/kit/OverviewCards.tsx" unused>
          <Connections />
        </Specimen>
        <Specimen name="BotNotification" from="bots/kit/OverviewCards.tsx" unused>
          <BotNotification
            {...who}
            mood="needs_you"
            text="Both builds are signed. Want me to publish 1.7.17?"
            onOpen={nothing}
          />
        </Specimen>
        <Specimen name="ThreadNote" from="bots/kit/OverviewCards.tsx" unused>
          <div className="flex flex-col items-start gap-4">
            <ThreadNote icon={Memory}>Saved to memory</ThreadNote>
            <ThreadNote icon={Moon}>Quiet until 8 AM</ThreadNote>
          </div>
        </Specimen>
      </Section>
      <Section title="With more bots" description="For later. Today there is one.">
        <Specimen name="BotListRow" from="bots/kit/OverviewCards.tsx" unused>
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
        </Specimen>
        <Specimen name="BotJobCard" from="bots/kit/BotJobCard.tsx" unused>
          <div className="w-full max-w-72">
            <BotJobCard {...RELEASE} onPick={nothing} />
          </div>
        </Specimen>
      </Section>
    </>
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
    <div className="flex flex-col gap-6">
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

function Suggestion({ who }: { who: Who }) {
  const [accepted, setAccepted] = useState(false);
  return (
    <SuggestionCard
      bot={who}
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

const PAGE_STATE: Partial<Record<BrowserMood, PageState>> = { needs_you: 'yours', done: 'open' };

function BrowserStates({ who }: { who: Who }) {
  const [mood, setMood] = useState<BrowserMood>('working');
  const [taken, setTaken] = useState(false);
  const putAway = () => {
    setTaken(false);
  };
  const { step, cursor, page } = BROWSER_STATES[mood];
  const browser: BotBrowser = {
    url: 'https://preview.fernway.test/signup',
    mood,
    steps: ['Opening the page', step],
    cursor,
  };
  return (
    <Section
      title="In its browser"
      description="Watch it work, take control any time, and see the proof as a picture."
    >
      <SegmentedControl
        label="Browser state"
        options={BROWSER_MOODS}
        value={mood}
        onChange={setMood}
        className="col-span-full justify-self-start"
      />
      <Specimen name="BrowserCard" from="bots/kit/BrowserCards.tsx">
        <BrowserCard
          url={browser.url}
          state={PAGE_STATE[mood] ?? 'live'}
          page={<BrowserStage browser={browser} page={<SamplePage page={page} />} />}
          onOpen={nothing}
          onTakeControl={() => {
            setTaken(true);
          }}
          onHandBack={nothing}
        />
        {taken && (
          <BrowserWindow
            name={who.name}
            address={<p className="flex-1 truncate text-body text-secondary">{browser.url}</p>}
            canGoBack={false}
            onBack={nothing}
            page={<SamplePage page={page} />}
            onClose={putAway}
            onHandBack={putAway}
          />
        )}
      </Specimen>
      <Specimen name="BrowserAway" from="bots/kit/BrowserCards.tsx" unused>
        <BrowserAway
          name={who.name}
          browser={browser}
          look={who.look}
          page={<SamplePage page={page} />}
          onOpen={nothing}
        />
      </Specimen>
      <Specimen name="BeforeAfterCard" from="bots/kit/BrowserCards.tsx" unused>
        <BeforeAfterCard
          title="The button fits now, and sign-up works"
          before={<SamplePage page={{ at: 'filled', fixed: false }} />}
          after={<SamplePage page={{ at: 'filled', fixed: true }} />}
        />
      </Specimen>
    </Section>
  );
}
