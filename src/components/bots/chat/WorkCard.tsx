import { motion } from 'framer-motion';
import { SPRING, prefersReducedMotion } from '../../../lib/motion';
import { BeforeAfterCard, BrowserCard } from '../kit/BrowserCards';
import { MemoryCard, PullRequestCard } from '../kit/DecisionCards';
import { DelegationCard } from '../kit/DelegationCard';
import { SuggestionsCard } from '../kit/SuggestionsCard';
import { AgentTalkCard, StatusCard, TeamCard } from '../kit/WorkCards';
import { AGENT_OPTIONS } from './agentOptions';
import { removeItem, setStartPolicy, type BotChatState } from './chatStore';
import { SamplePage } from './SamplePage';
import type { ChatItem } from './types';
import {
  changeJob,
  declinePlan,
  dropSuggestion,
  handBack,
  mergePullRequest,
  pickSuggestion,
  saveMemory,
  startPlan,
  stopAgent,
  takeOver,
  toggleBrowserBeside,
  undoMemory,
} from './workActions';

type WorkItem = Exclude<ChatItem, { kind: 'text' | 'choice' | 'file' }>;

/** Whether a message is a card of its own rather than something in a bubble. */
export function isWork(item: ChatItem): item is WorkItem {
  return !['text', 'choice', 'file'].includes(item.kind);
}

/** Work in the chat: a card from the kit that keeps changing where it stands. */
export function WorkCard({
  item,
  chat,
  arriving,
}: {
  item: WorkItem;
  chat: BotChatState;
  arriving: boolean;
}) {
  return (
    <motion.div
      initial={arriving && !prefersReducedMotion() ? { opacity: 0, y: 8, scale: 0.98 } : false}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      transition={SPRING.press}
      style={{ transformOrigin: 'bottom left' }}
      className="w-full"
    >
      <CardFor item={item} chat={chat} />
    </motion.div>
  );
}

function CardFor({ item, chat }: { item: WorkItem; chat: BotChatState }) {
  switch (item.kind) {
    case 'checklist':
      return <StatusCard title={item.title} lines={item.lines} />;
    case 'suggestions':
      return (
        <SuggestionsCard
          suggestions={item.suggestions}
          onPick={(suggestion) => {
            pickSuggestion(item, suggestion);
          }}
          onDismiss={(id) => {
            dropSuggestion(item, id);
          }}
        />
      );
    case 'plan':
      return (
        <DelegationCard
          jobs={item.jobs}
          agents={AGENT_OPTIONS}
          policy={chat.startPolicy}
          state={item.state}
          onChange={(job) => {
            changeJob(item.id, job);
          }}
          onPolicy={setStartPolicy}
          onStart={() => {
            startPlan(item);
          }}
          onDismiss={() => {
            declinePlan(item.id);
          }}
        />
      );
    case 'team':
      return (
        <TeamCard
          agents={item.agents}
          onStop={(id) => {
            stopAgent(item, id);
          }}
        />
      );
    case 'talk':
      return (
        <AgentTalkCard
          provider={item.provider}
          task={item.task}
          turns={item.turns}
          bot={{ name: chat.name, look: chat.look, mood: 'idle' }}
        />
      );
    case 'pull-request':
      return (
        <PullRequestCard
          pr={item.pr}
          fixes={item.fixes}
          merging={item.merging}
          onMerge={() => {
            mergePullRequest(item.id);
          }}
        />
      );
    case 'memory':
      return (
        <MemoryCard
          text={item.text}
          saved={item.saved}
          onSave={(text) => {
            saveMemory(item.id, text);
          }}
          onDismiss={() => {
            removeItem(item.id);
          }}
          onUndo={() => {
            undoMemory(item);
          }}
        />
      );
    case 'browser':
      return (
        <BrowserCard
          browser={item.browser}
          look={chat.look}
          page={<SamplePage page={item.page} />}
          beside={
            chat.panel.open &&
            chat.panel.view === 'browser' &&
            item === chat.items.findLast((other) => other.kind === 'browser')
          }
          onOpenBeside={toggleBrowserBeside}
          onTakeOver={() => {
            takeOver(item);
          }}
          onHandBack={() => {
            handBack(item);
          }}
        />
      );
    case 'before-after':
      return (
        <BeforeAfterCard
          title={item.title}
          before={<SamplePage page={item.before} />}
          after={<SamplePage page={item.after} />}
        />
      );
  }
}
