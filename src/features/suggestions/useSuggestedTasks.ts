import { useEffect, useState, type DOMAttributes } from 'react';
import type { BotSuggestedTask, SuggestedTask } from '@droidex/protocol';
import { startFocusedPoll } from '../../hooks/useDocumentVisible';
import { useStoreSelector } from '../../hooks/useStore';
import { showBotTasks, showSuggestedTasks } from '../../lib/commands';

const NONE: readonly never[] = [];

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

const LOOK_AGAIN_MS = 5 * 60 * 1_000;

/** Has DROIDEX look for what Bot could take on, now and while Bot's chat is in view. */
export function useLookForBotTasks(): void {
  // Announced anew after a reconnect and when the tasks are forgotten, which both take asking again.
  const settings = useStoreSelector((state) => state.suggestionSettings);
  useEffect(() => {
    if (!settings?.tasks) return;
    showBotTasks();
    return startFocusedPoll(LOOK_AGAIN_MS, 1, showBotTasks);
  }, [settings]);
}

/** What it found, best first. `isOn` is absent until the sidecar says. */
export function useBotTasks(): {
  isOn: boolean | undefined;
  tasks: readonly BotSuggestedTask[];
  still: DOMAttributes<HTMLElement>;
} {
  const settings = useStoreSelector((state) => state.suggestionSettings);
  const tasks = useStoreSelector((state) => state.botTasks);
  const isOn = settings?.tasks;
  const [shown, still] = useStill(
    isOn ? tasks : NONE,
    `${String(isOn)}:${String(settings?.tasksForgottenAt)}`,
  );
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
