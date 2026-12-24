import { useState, type DOMAttributes, type MouseEvent } from 'react';
import type { SuggestedTask } from '@droidex/protocol';
import { Chat, CircleDashed, X } from '@droidex/icons';
import { Button } from '../../components/ui/Button';
import { HoverCard } from '../../components/ui/HoverCard';
import { Tooltip } from '../../components/ui/Tooltip';
import { useStoreDispatch } from '../../hooks/useStore';
import { hideSuggestedTask, restoreSuggestedTask } from '../../lib/commands';
import { openSince, taskPrompt, whyOpen } from './taskWords';

// The heading above matters more, so each line needs the height for both, and
// a split too small for any shows none.
const ROOM_FOR_LIST = '[@container(max-height:8rem)_or_(max-width:20rem)]:hidden';
const ROOM_FOR_LINE = [
  '',
  '[@container(max-height:14rem)]:hidden',
  '[@container(max-height:16rem)]:hidden',
];

/**
 * Work the repository's chats left open, one quiet line each, resting on the
 * composer. Pressing one fills the composer with a prompt to edit, and its
 * card says where the work comes from.
 */
export function SuggestedTasks({
  cwd,
  tasks,
  still,
}: {
  cwd: string;
  tasks: readonly SuggestedTask[];
  /** From `useSuggestedTasks`: keeps the lines in place while in use. */
  still: DOMAttributes<HTMLElement>;
}) {
  return (
    // Inset like the strip on the composer below, so both start on one edge.
    <ul
      aria-label="Suggested tasks"
      className={`mx-auto w-full max-w-composer animate-fade-in px-14 ${ROOM_FOR_LIST}`}
      {...still}
    >
      {tasks.map((task, index) => (
        <TaskLine key={task.key} cwd={cwd} task={task} roomClass={ROOM_FOR_LINE[index]} />
      ))}
    </ul>
  );
}

function TaskLine({
  cwd,
  task,
  roomClass = '',
}: {
  cwd: string;
  task: SuggestedTask;
  roomClass?: string;
}) {
  const dispatch = useStoreDispatch();
  // A hidden line keeps its place, so the next one never slides under the pointer.
  // It holds for this list only: one that brings the task back shows it again.
  const [hidden, setHidden] = useState<SuggestedTask | null>(null);
  // Hiding and undoing each take their own button away. The keyboard goes on from
  // the next, and on a touch screen, where no pointer rests on the list, its
  // focus is what keeps the lines still.
  const [takesFocus, setTakesFocus] = useState(false);
  const answer = (hide: boolean) => (event: MouseEvent) => {
    // The second click of a double click would land on the button that took this one's place.
    if (event.detail > 1) return;
    if (hide) hideSuggestedTask(cwd, task.key);
    else restoreSuggestedTask(cwd, task.key);
    setHidden(hide ? task : null);
    setTakesFocus(event.detail === 0 || matchMedia('(hover: none)').matches);
  };
  if (hidden === task) {
    return (
      <li className={`flex h-control-md items-center justify-between pl-2.5 ${roomClass}`}>
        <span role="status" className="truncate text-body text-muted">
          Won’t be suggested again
        </span>
        <Button
          variant="ghost"
          size="sm"
          aria-label={`Undo: suggest ${task.title} again`}
          autoFocus={takesFocus}
          onMouseDown={keepFocus}
          onClick={answer(false)}
        >
          Undo
        </Button>
      </li>
    );
  }
  return (
    <li
      className={`group flex h-control-md items-center rounded-md pr-0.5 transition-colors duration-150 ease-out focus-within:bg-elevated hover:bg-elevated ${roomClass}`}
    >
      <Tooltip
        variant="card"
        placement="top-start"
        className="h-full min-w-0 flex-1"
        label={
          <HoverCard
            icon={<Chat aria-hidden="true" className="size-icon-sm shrink-0" />}
            context={whyOpen(task)}
            title={task.title}
            {...(task.quote ? { description: `“${task.quote}”` } : {})}
            notes={[{ label: 'Open since', text: openSince(task) }]}
          />
        }
      >
        <button
          type="button"
          autoFocus={takesFocus}
          onClick={(event) => {
            // The lines may have moved up by the second click of a double click.
            if (event.detail > 1) return;
            dispatch({ type: 'SEED_COMPOSER', text: taskPrompt(task) });
          }}
          className="flex h-full w-full items-center gap-2.5 rounded-md pl-2.5 text-left text-body text-secondary transition-colors duration-150 ease-out group-focus-within:text-primary group-hover:text-primary"
        >
          <CircleDashed aria-hidden="true" className="size-icon-sm shrink-0 text-muted" />
          <span className="truncate">{task.title}</span>
        </button>
      </Tooltip>
      <Tooltip label="Don’t suggest again">
        <Button
          variant="ghost"
          size="sm"
          icon={X}
          aria-label={`Don’t suggest again: ${task.title}`}
          onMouseDown={keepFocus}
          onClick={answer(true)}
          className="opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 [@media(hover:none)]:opacity-100"
        />
      </Tooltip>
    </li>
  );
}

/** A press leaves the caret in the composer. */
function keepFocus(event: MouseEvent) {
  event.preventDefault();
}
