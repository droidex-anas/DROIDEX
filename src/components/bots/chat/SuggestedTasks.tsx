import { useState } from 'react';
import { Lightbulb } from '@droidex/icons';
import type { BotSuggestedTask } from '@droidex/protocol';
import { useBotTasks } from '../../../features/suggestions/useSuggestedTasks';
import { useStoreDispatch } from '../../../hooks/useStore';
import { workspaceName } from '../../../lib/workspaces';
import { Button } from '../../ui/Button';
import { Row } from '../../ui/Row';
import { OpensMark } from '../kit/BotCard';
import { ActivityGroup } from './ActivityGroup';
import { handOver } from './act';
import { showPage } from './botUi';

/** What the bot could take on next, each one ready to start. */
export function SuggestedTasks() {
  const { isOn, tasks, still } = useBotTasks();
  const dispatch = useStoreDispatch();
  if (isOn === undefined || (isOn && tasks.length === 0)) return null;
  return (
    <ActivityGroup title="Suggested" count={isOn ? tasks.length : undefined}>
      {isOn ? (
        <ul {...still}>
          {tasks.map((task) => (
            <SuggestedRow key={`${task.workspace}:${task.key}`} task={task} />
          ))}
        </ul>
      ) : (
        <Row
          icon={<Lightbulb />}
          label={<span className="text-muted">Suggested tasks are off</span>}
          trailing={<OpensMark />}
          onClick={() => {
            dispatch({ type: 'OPEN_SETTINGS', request: { tab: 'Suggestions' } });
          }}
        />
      )}
    </ActivityGroup>
  );
}

function SuggestedRow({ task }: { task: BotSuggestedTask }) {
  const { workspace, key, title, why } = task;
  // It leaves the list by itself. One you took back comes again as a new task.
  const [start, setStart] = useState<{ task: BotSuggestedTask; went: boolean } | null>(null);
  const starting = start?.task === task;
  const press = async () => {
    setStart({ task, went: false });
    setStart((await handOver(task)) ? { task, went: true } : null);
  };
  return (
    <li className="flex animate-fade-in items-center rounded-lg transition-colors duration-quick ease-out hover:bg-elevated">
      <button
        type="button"
        disabled={starting}
        onClick={() => {
          showPage({ kind: 'suggestion', workspace, key });
        }}
        className="flex min-w-0 flex-1 gap-3 rounded-lg px-3 py-2.5 text-left focus-visible:-outline-offset-2 enabled:active:bg-active"
      >
        <Lightbulb aria-hidden="true" className="mt-px size-icon-md shrink-0 text-muted" />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-body-strong text-primary">{title}</span>
          <span className="mt-0.5 block truncate text-body text-muted">
            {workspaceName(workspace)} · {why}
          </span>
        </span>
      </button>
      {starting && start.went ? (
        <span role="status" className="mr-3 shrink-0 text-body text-muted">
          Started
        </span>
      ) : (
        <Button
          size="sm"
          shape="round"
          // The row's hover fill would swallow the ordinary one.
          variant="raised"
          loading={starting}
          busy={starting}
          aria-label={`Start: ${title}`}
          onClick={(event) => {
            // React hears no blur from a row that goes away, and the list would stay held still.
            event.currentTarget.blur();
            void press();
          }}
          className="mr-3"
        >
          Start
        </Button>
      )}
    </li>
  );
}
