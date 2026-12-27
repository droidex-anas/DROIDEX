import { useRef, useState } from 'react';
import { CircleDashed, Lightbulb } from '@droidex/icons';
import type { BotSuggestedTask, BotTaskSource } from '@droidex/protocol';
import { useBotTasks } from '../../../features/suggestions/useSuggestedTasks';
import { hideSuggestedTask, restoreSuggestedTask } from '../../../lib/commands';
import { openExternal } from '../../../lib/onboarding';
import { pushToast } from '../../../lib/toast';
import { workspaceName } from '../../../lib/workspaces';
import { Button } from '../../ui/Button';
import { Card } from '../../ui/Card';
import { cn } from '../../ui/cn';
import { useScrolling } from '../../ui/useScrolling';
import { BotCardRow } from '../kit/BotCard';
import { handOver } from './act';
import { showPage } from './botUi';
import { dayName, formatTime } from './chatTime';
import { JobPart } from './JobPart';
import { StepItem } from './JobStory';
import { useUserChat } from './userChat';

const UNDO_MS = 6_000;

/** A task the bot could take on: what it would do, step by step, and the button to start it. */
export function SuggestionPage({ workspace, taskKey }: { workspace: string; taskKey: string }) {
  const scrollRef = useRef<HTMLDivElement>(null);
  useScrolling(scrollRef);
  const { tasks } = useBotTasks();
  const listed = tasks.find((task) => task.workspace === workspace && task.key === taskKey);
  // It may be settled while you read it, which should not take the page away.
  const [opened] = useState(listed);
  const task = listed ?? opened;
  if (!task) return <NoLonger className="px-4 pt-2" />;
  const { title, why, outline, sources, notedAt } = task;
  return (
    <>
      <div
        ref={scrollRef}
        className="scrollbar-while-scrolling flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto pb-6 pl-4 pr-2.5 pt-2"
      >
        <header>
          <h2 className="text-pretty text-heading text-primary">{title}</h2>
          {outline && (
            <p className="mt-2 text-pretty text-prose text-secondary">{outline.summary}</p>
          )}
          <p className="mt-3 flex gap-2 text-body text-muted">
            <Lightbulb aria-hidden="true" className="mt-px size-icon-md shrink-0" />
            <span className="min-w-0 flex-1 text-pretty">
              {workspaceName(workspace)} · {why}
              {notedAt !== undefined && ` · ${dayName(notedAt)} ${formatTime(notedAt)}`}
            </span>
          </p>
        </header>
        {outline && <Steps steps={outline.steps} />}
        {sources.length > 0 && (
          <JobPart title="What it’s about">
            {sources.map((source) => (
              <SourceRow key={'url' in source ? source.url : source.chat} source={source} />
            ))}
          </JobPart>
        )}
      </div>
      <footer className="flex shrink-0 flex-col gap-1 px-4 pb-4 pt-2">
        {listed ? <Answer task={listed} /> : <NoLonger className="text-center" />}
      </footer>
    </>
  );
}

function NoLonger({ className }: { className: string }) {
  return (
    <p className={cn('text-body text-muted', className)}>
      This is no longer among the suggestions.
    </p>
  );
}

function Steps({ steps }: { steps: readonly string[] }) {
  return (
    <Card as="section" aria-label="Steps" padded>
      <ol>
        {steps.map((step, index) => (
          <StepItem
            key={step}
            mark={<CircleDashed className="size-icon-md text-muted" />}
            last={index === steps.length - 1}
          >
            <span className="min-w-0 flex-1 text-pretty text-body text-primary">{step}</span>
          </StepItem>
        ))}
      </ol>
    </Card>
  );
}

function SourceRow({ source }: { source: BotTaskSource }) {
  return 'url' in source ? (
    <BotCardRow
      leading={null}
      title={source.label}
      opensOutside
      onOpen={() => {
        void openExternal(source.url);
      }}
    />
  ) : (
    <ChatRow id={source.chat} label={source.label} />
  );
}

function ChatRow({ id, label }: { id: string; label: string }) {
  const chat = useUserChat(id);
  return <BotCardRow leading={null} title={label} onOpen={chat?.open} />;
}

function Answer({ task }: { task: BotSuggestedTask }) {
  const { workspace, key } = task;
  return (
    <>
      <Button
        variant="primary"
        className="w-full"
        onClick={() => {
          // Where it leaves the list, or stays when it did not go.
          showPage({ kind: 'about' });
          void handOver(task);
        }}
      >
        Start task
      </Button>
      <Button
        variant="ghost"
        className="w-full"
        onClick={() => {
          hideSuggestedTask(workspace, key);
          showPage({ kind: 'about' });
          pushToast('Won’t be suggested again', 'info', UNDO_MS, {
            label: 'Undo',
            run: () => {
              restoreSuggestedTask(workspace, key);
            },
          });
        }}
      >
        Don’t suggest again
      </Button>
    </>
  );
}
