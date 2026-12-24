import { useEffect, useState } from 'react';
import type { SuggestedTask, SuggestedTaskChoice } from '@droidex/protocol';
import { Chat, Check, Clock, EyeOff, type IconComponent } from '@droidex/icons';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { Tooltip } from '../../components/ui/Tooltip';
import { useStoreDispatch } from '../../hooks/useStore';
import { hideSuggestedTask, restoreSuggestedTask } from '../../lib/commands';
import { taskPrompt, whyOpen } from './taskWords';

const CHOICES: readonly {
  choice: SuggestedTaskChoice;
  label: string;
  icon: IconComponent;
  outcome: string;
}[] = [
  { choice: 'snoozed', label: 'Not now', icon: Clock, outcome: 'Hidden for three days' },
  { choice: 'done', label: 'Done', icon: Check, outcome: 'Marked as done' },
  {
    choice: 'dismissed',
    label: 'Don’t suggest',
    icon: EyeOff,
    outcome: 'Won’t be suggested again',
  },
];

/**
 * Work the repository's chats left open. Pressing one fills the composer with
 * a prompt to edit; hovering or focusing it shows how that prompt starts.
 */
export function SuggestedTasks({
  cwd,
  tasks,
  onPreview,
}: {
  cwd: string;
  tasks: readonly SuggestedTask[];
  onPreview: (prompt: string | null) => void;
}) {
  // A preview must not outlive its rows, or the composer keeps showing it.
  useEffect(
    () => () => {
      onPreview(null);
    },
    [onPreview],
  );
  return (
    <Card>
      <ul aria-label="Suggested tasks" className="flex flex-col p-1">
        {tasks.map((task) => (
          <TaskRow key={task.key} cwd={cwd} task={task} onPreview={onPreview} />
        ))}
      </ul>
    </Card>
  );
}

function TaskRow({
  cwd,
  task,
  onPreview,
}: {
  cwd: string;
  task: SuggestedTask;
  onPreview: (prompt: string | null) => void;
}) {
  const dispatch = useStoreDispatch();
  // An answered row keeps its place, so the next one never slides under the pointer.
  const [outcome, setOutcome] = useState<string | null>(null);
  const [isBack, setIsBack] = useState(false);
  if (outcome) {
    return (
      <li className="flex h-14 items-center gap-3 rounded-lg pl-3 pr-2">
        <span role="status" className="min-w-0 flex-1 truncate text-caption text-muted">
          {outcome}: {task.title}
        </span>
        <Button
          autoFocus
          variant="ghost"
          size="sm"
          onClick={() => {
            restoreSuggestedTask(cwd, task.key);
            setOutcome(null);
            setIsBack(true);
          }}
        >
          Undo
        </Button>
      </li>
    );
  }
  const preview = () => {
    onPreview(task.title);
  };
  const endPreview = () => {
    onPreview(null);
  };
  return (
    <li className="group flex h-14 items-center gap-2 rounded-lg pr-2 transition-colors duration-150 ease-out focus-within:bg-elevated hover:bg-elevated">
      <button
        type="button"
        // Undo is gone once it is pressed, and the keyboard goes on from here.
        autoFocus={isBack}
        onClick={() => {
          endPreview();
          dispatch({ type: 'SEED_COMPOSER', text: taskPrompt(task) });
        }}
        onMouseEnter={preview}
        onMouseLeave={endPreview}
        onFocus={preview}
        onBlur={endPreview}
        className="flex h-full min-w-0 flex-1 flex-col justify-center rounded-lg pl-3 text-left"
      >
        <span className="w-full truncate text-body text-primary">{task.title}</span>
        <span className="w-full truncate text-caption text-muted">{whyOpen(task)}</span>
      </button>
      <div className="flex shrink-0 items-center opacity-0 transition-opacity duration-150 ease-out group-focus-within:opacity-100 group-hover:opacity-100">
        <Tooltip label={`Open “${task.sources[0].title}”`}>
          <Button
            variant="ghost"
            size="sm"
            icon={Chat}
            aria-label={`Open the chat “${task.sources[0].title}”`}
            onClick={() => {
              dispatch({ type: 'SET_ACTIVE_SESSION', id: task.sources[0].appSessionId });
            }}
          />
        </Tooltip>
        {CHOICES.map(({ choice, label, icon, outcome: chosen }) => (
          <Tooltip key={choice} label={label}>
            <Button
              variant="ghost"
              size="sm"
              icon={icon}
              aria-label={`${label}: ${task.title}`}
              onClick={() => {
                hideSuggestedTask(cwd, task.key, choice);
                setOutcome(chosen);
              }}
            />
          </Tooltip>
        ))}
      </div>
    </li>
  );
}
