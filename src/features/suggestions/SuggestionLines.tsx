import { useRef, useState, type MouseEvent, type ReactNode } from 'react';
import type { SuggestedTask } from '@droidex/protocol';
import { Undo, X } from '@droidex/icons';
import { Button } from '../../components/ui/Button';
import { Row } from '../../components/ui/Row';
import { SectionHeader } from '../../components/ui/SectionHeader';
import { Tooltip } from '../../components/ui/Tooltip';
import { useStoreDispatch } from '../../hooks/useStore';
import { hideSuggestedTask, restoreSuggestedTask } from '../../lib/commands';
import { isStuck, taskPrompt, whyOpen } from './taskWords';
import { useSuggestedTasks } from './useSuggestedTasks';

const LINES = 3;
const FOLDER_PROMPTS = [
  'Explain how this project works',
  'Review my latest changes',
  'Suggest what to build next',
];
const OPEN_PROMPTS = [
  'Plan a new app with me',
  'Research a question for me',
  'Write a small script for a job I repeat',
];

/**
 * Three lines under a new chat's composer: work the folder's chats left open,
 * then starting prompts. There are always three, so tasks that arrive late take
 * a line's place and move nothing. Pressing one fills the composer to edit. The
 * dot says what a line is: blue for open work, amber for work that is stuck, grey
 * for a prompt that is always there.
 */
export function SuggestionLines({ cwd }: { cwd: string | null }) {
  const dispatch = useStoreDispatch();
  const { tasks, still } = useSuggestedTasks(cwd);
  const picked = useRef<string>(undefined);
  const pick = (text: string) => (event: MouseEvent) => {
    // The first click of a double click may have moved the lines.
    if (event.detail > 1) return;
    dispatch({ type: 'SEED_COMPOSER', text, inPlaceOf: picked.current });
    picked.current = text;
  };
  const prompts = cwd ? FOLDER_PROMPTS : OPEN_PROMPTS;
  return (
    <div data-snow-clear className="w-full px-2">
      <SectionHeader title="Suggested" className="px-3" />
      <ul aria-label="Suggested" className="[container-type:inline-size]" {...still}>
        {cwd &&
          tasks.map((task) => (
            <TaskLine
              key={task.key}
              cwd={cwd}
              task={task}
              icon={<SuggestionMark tone={isStuck(task) ? 'bg-warning' : 'bg-link'} />}
              why={whyOpen(task)}
              isStuck={isStuck(task)}
              onPick={pick(taskPrompt(task))}
            />
          ))}
        {prompts.slice(0, LINES - tasks.length).map((prompt) => (
          <li key={prompt} className="group animate-fade-in">
            <Row
              icon={<SuggestionMark tone="bg-text/25" />}
              label={<LineText>{prompt}</LineText>}
              onClick={pick(prompt)}
            />
          </li>
        ))}
      </ul>
    </div>
  );
}

/** What a line is, before a word of it is read. */
export function SuggestionMark({ tone }: { tone: 'bg-link' | 'bg-warning' | 'bg-text/25' }) {
  return <span aria-hidden="true" className={`size-1.5 rounded-full ${tone}`} />;
}

function LineText({ children }: { children: string }) {
  return (
    <span className="text-secondary transition-colors duration-150 ease-out group-focus-within:text-primary group-hover:text-primary">
      {children}
    </span>
  );
}

const SHOWN_IN_USE =
  'opacity-0 transition-opacity duration-150 ease-out group-focus-within:opacity-100 group-hover:opacity-100';

/** One suggested task, and the way to hide it. */
export function TaskLine({
  cwd,
  task,
  icon,
  why,
  isStuck = false,
  isStacked = false,
  onPick,
}: {
  cwd: string;
  /** Another object under the same key is the task suggested anew. */
  task: Pick<SuggestedTask, 'key' | 'title'>;
  icon?: ReactNode;
  why: string;
  isStuck?: boolean;
  /** In a narrow list, so the reason goes below the title. */
  isStacked?: boolean;
  onPick: (event: MouseEvent) => void;
}) {
  // A hidden line keeps its place, so the next one never slides under the pointer.
  // It holds for this list only: one that brings the task back shows it again.
  const [hidden, setHidden] = useState<typeof task | null>(null);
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
      <li className="relative">
        <Row
          icon={icon && null}
          label={<span className="text-muted">Won’t be suggested again</span>}
          role="status"
        />
        <Tooltip label="Undo" className="absolute inset-y-0 right-1 flex items-center">
          <Button
            variant="ghost"
            size="sm"
            icon={Undo}
            aria-label={`Undo: suggest ${task.title} again`}
            autoFocus={takesFocus}
            onMouseDown={keepFocus}
            onClick={answer(false)}
          />
        </Tooltip>
      </li>
    );
  }
  return (
    <li className="group relative animate-fade-in">
      <Row
        icon={icon}
        autoFocus={takesFocus}
        // A narrow list has no room for the reason beside the title.
        title={`${task.title}. ${why}`}
        label={
          isStacked ? (
            <>
              <span className="block truncate">
                <LineText>{task.title}</LineText>
              </span>
              <span className="block truncate text-caption text-muted">{why}</span>
            </>
          ) : (
            <LineText>{task.title}</LineText>
          )
        }
        // The title keeps its room before the note does.
        labelClassName={isStacked ? 'py-1.5' : 'grow-0 basis-auto'}
        trailing={
          !isStacked && (
            <span
              className={`min-w-0 flex-1 truncate text-right text-caption ${isStuck ? 'text-warning' : 'text-muted'} [@container(max-width:36rem)]:hidden ${SHOWN_IN_USE}`}
            >
              {why}
            </span>
          )
        }
        // The cross at the end stands clear of both.
        className="pr-9 group-hover:before:bg-raised-hover"
        onClick={onPick}
      />
      <Tooltip label="Don’t suggest again" className="absolute inset-y-0 right-1 flex items-center">
        <Button
          variant="ghost"
          size="sm"
          icon={X}
          aria-label={`Don’t suggest again: ${task.title}`}
          onMouseDown={keepFocus}
          onClick={answer(true)}
          className={`${SHOWN_IN_USE} [@media(hover:none)]:opacity-100`}
        />
      </Tooltip>
    </li>
  );
}

/** A press leaves the caret in the composer. */
function keepFocus(event: MouseEvent) {
  event.preventDefault();
}
