import { useEffect, useState, type DOMAttributes } from 'react';
import type { BotSuggestedTask, SuggestedTask } from '@droidex/protocol';
import { useStoreSelector } from '../../hooks/useStore';
import { showBotTasks, showSuggestedTasks } from '../../lib/commands';

const NONE: readonly SuggestedTask[] = [];

/**
 * The work left open in the folder a new chat starts in, and what the element
 * around its rows needs so none of them moves while in use.
 */
export function useSuggestedTasks(cwd: string | null): {
  tasks: readonly SuggestedTask[];
  still: DOMAttributes<HTMLElement>;
} {
  // Null until the sidecar announces it, which an older laptop never does.
  const isOn = useStoreSelector((state) => state.suggestionSettings?.tasks === true);
  const tasks = useStoreSelector((state) => (cwd ? state.suggestedTasks.byFolder[cwd] : undefined));
  const forgottenAt = useStoreSelector((state) => state.suggestedTasks.forgottenAt);
  useEffect(() => {
    if (cwd && isOn) showSuggestedTasks(cwd);
  }, [cwd, isOn, forgottenAt]);
  const [shown, still] = useStill(tasks ?? NONE, `${String(forgottenAt)}:${cwd ?? ''}`);
  return { tasks: shown, still };
}

/** The same for Bot's panel, from every repository. `isOn` is absent until the sidecar says. */
export function useBotTasks(): {
  isOn: boolean | undefined;
  tasks: readonly BotSuggestedTask[];
  still: DOMAttributes<HTMLElement>;
} {
  // Announced anew after a reconnect and when the tasks are forgotten, which both take asking again.
  const settings = useStoreSelector((state) => state.suggestionSettings);
  const tasks = useStoreSelector((state) => state.botTasks);
  const isOn = settings?.tasks;
  useEffect(() => {
    if (settings?.tasks) showBotTasks();
  }, [settings]);
  const [shown, still] = useStill(tasks, String(settings?.tasksForgottenAt));
  return { isOn, tasks: shown, still };
}

/**
 * Keeps what the pointer or the keyboard is on in place: a newer value waits
 * until both have left. Another `scope` shows its own at once.
 */
function useStill<T>(latest: T, scope: string): [T, DOMAttributes<HTMLElement>] {
  const [held, setHeld] = useState<{ value: T; scope: string } | null>(null);
  const [isPointed, setIsPointed] = useState(false);
  const [isFocused, setIsFocused] = useState(false);
  const isHeld = (isPointed || isFocused) && held?.scope === scope;
  const value = isHeld ? held.value : latest;
  const hold = () => {
    setHeld({ value, scope });
  };
  return [
    value,
    {
      onPointerEnter: () => {
        hold();
        setIsPointed(true);
      },
      onPointerLeave: () => {
        setIsPointed(false);
      },
      onFocus: () => {
        hold();
        setIsFocused(true);
      },
      onBlur: ({ currentTarget, relatedTarget }) => {
        if (!currentTarget.contains(relatedTarget)) setIsFocused(false);
      },
    },
  ];
}
