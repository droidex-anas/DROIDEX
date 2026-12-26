import { useState } from 'react';
import type { BotSuggestedTask } from '@droidex/protocol';
import { bot } from '../../../features/bot/bot';
import { TaskLine } from '../../../features/suggestions/SuggestionLines';
import { useBotTasks } from '../../../features/suggestions/useSuggestedTasks';
import { useStoreDispatch } from '../../../hooks/useStore';
import { Row } from '../../ui/Row';
import { OpensMark } from '../kit/BotCard';
import { attempt } from './act';

/** Work left open in your chats, from every repository, to hand to the bot with a press. */
export function SuggestedTasks() {
  const { isOn, tasks, still } = useBotTasks();
  const dispatch = useStoreDispatch();
  if (isOn === undefined || (isOn && tasks.length === 0)) return null;
  return (
    <section aria-label="Suggested">
      <h3 className="px-3 pb-1 pt-4 text-label text-muted">Suggested</h3>
      {isOn ? (
        <ul {...still}>
          {tasks.map((task) => (
            <Task key={`${task.workspace}:${task.key}`} task={task} />
          ))}
        </ul>
      ) : (
        <Row
          label={<span className="text-muted">Suggested tasks are off</span>}
          trailing={<OpensMark />}
          onClick={() => {
            dispatch({ type: 'OPEN_SETTINGS', request: { tab: 'Suggestions' } });
          }}
        />
      )}
    </section>
  );
}

function Task({ task }: { task: BotSuggestedTask }) {
  const { workspace, key, title } = task;
  // It leaves the list by itself. One you took back comes again as a new task.
  const [given, setGiven] = useState<BotSuggestedTask | null>(null);
  const give = async () => {
    setGiven(task);
    // The bot reads the brief too, so the chat shows only what you asked.
    const sent = await attempt(bot.sendHomeMessage(`Do this: ${title}`, { workspace, key }));
    if (!sent) setGiven(null);
  };
  if (given === task)
    return (
      <li>
        <Row icon={null} label={<span className="text-muted">Handed over</span>} role="status" />
      </li>
    );
  return (
    <TaskLine
      cwd={workspace}
      task={task}
      inPanel
      onPick={(event) => {
        if (event.detail > 1) return;
        // React hears no blur from a line that goes away, and the list would stay held still.
        if (event.currentTarget instanceof HTMLElement) event.currentTarget.blur();
        void give();
      }}
    />
  );
}
