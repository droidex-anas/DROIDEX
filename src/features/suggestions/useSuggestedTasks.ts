import { useEffect, useState, type DOMAttributes } from 'react';
import type { SuggestedTask } from '@droidex/protocol';
import { useStoreSelector } from '../../hooks/useStore';
import { showSuggestedTasks } from '../../lib/commands';

const NONE: readonly SuggestedTask[] = [];

/** The work left open in the folder a new chat starts in, asked for while its screen shows. */
export function useSuggestedTasks(cwd: string | null): readonly SuggestedTask[] {
  const isConnected = useStoreSelector((state) => state.connection === 'connected');
  const tasks = useStoreSelector((state) =>
    cwd && state.suggestionSettings?.tasks ? state.suggestedTasks[cwd] : undefined,
  );
  useEffect(() => {
    if (!cwd || !isConnected) return;
    showSuggestedTasks(cwd);
    return () => {
      showSuggestedTasks(null);
    };
  }, [cwd, isConnected]);
  return tasks ?? NONE;
}

/**
 * Keeps what the pointer or the keyboard is on in place: a newer value waits
 * until both have left. Another `scope` shows its own at once.
 */
export function useStill<T>(
  latest: T,
  scope: string | null,
): [T, DOMAttributes<HTMLElement> & { 'data-still'?: true }] {
  const [held, setHeld] = useState<{ value: T; scope: string | null } | null>(null);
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
