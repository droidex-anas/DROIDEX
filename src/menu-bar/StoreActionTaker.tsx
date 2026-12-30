import { useMemo, type ReactNode } from 'react';
import {
  StoreContext,
  useStoreContext,
  type Action,
  type StoreContextValue,
} from '../hooks/useStore';

/** Lets a window answer some actions itself: one that `takes` returns true for never reaches the store. */
export function StoreActionTaker({
  takes,
  children,
}: {
  takes: (action: Action) => boolean;
  children: ReactNode;
}) {
  const store = useStoreContext();
  const value = useMemo<StoreContextValue>(
    () => ({
      ...store,
      dispatch: (action) => {
        if (!takes(action)) store.dispatch(action);
      },
    }),
    [store, takes],
  );
  return <StoreContext.Provider value={value}>{children}</StoreContext.Provider>;
}
