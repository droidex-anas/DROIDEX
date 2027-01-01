import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';

import { toast } from '../../lib/toast';
import { TranscriptReachChromeContext } from './transcriptReachContext';
import { useTranscriptReach, type UseTranscriptReachOptions } from './useTranscriptReach';
import { named } from '../../lib/lazyNamed';

const TranscriptReachBar = lazy(named(() => import('./TranscriptReachBar'), 'TranscriptReachBar'));

export function TranscriptReachHost({
  children,
  ...options
}: UseTranscriptReachOptions & { children: ReactNode }) {
  const { state, dispatch, activeRowId, matchRowIds, countLabel, scopeNotice, copyRange } =
    useTranscriptReach(options);
  const [copied, setCopied] = useState(false);
  const copiedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (copiedTimer.current) globalThis.clearTimeout(copiedTimer.current);
    },
    [],
  );

  const onSelectRangeRow = useCallback(
    (itemKey: string) => {
      dispatch({ type: 'selectRangeRow', itemKey });
    },
    [dispatch],
  );

  const chrome = useMemo(
    () => ({
      activeRowId,
      matchRowIds,
      rangeSelecting: state.rangeSelecting,
      rangeStartKey: state.rangeStartKey,
      rangeEndKey: state.rangeEndKey,
      onSelectRangeRow,
    }),
    [
      activeRowId,
      matchRowIds,
      onSelectRangeRow,
      state.rangeEndKey,
      state.rangeSelecting,
      state.rangeStartKey,
    ],
  );

  const onCopyRange = useCallback(() => {
    void copyRange().then((ok) => {
      if (!ok) {
        toast.error('Could not copy that range.');
        return;
      }
      toast.success('Copied conversation range.');
      setCopied(true);
      if (copiedTimer.current) globalThis.clearTimeout(copiedTimer.current);
      copiedTimer.current = globalThis.setTimeout(() => {
        copiedTimer.current = null;
        setCopied(false);
      }, 1200);
    });
  }, [copyRange]);

  return (
    <TranscriptReachChromeContext.Provider value={chrome}>
      {children}
      <div className="pointer-events-none absolute right-3 top-2 z-20">
        {state.open && (
          <Suspense fallback={null}>
            <TranscriptReachBar
              state={state}
              dispatch={dispatch}
              countLabel={countLabel}
              scopeNotice={scopeNotice}
              onLoadOlder={options.onLoadOlder}
              onCopyRange={onCopyRange}
              copied={copied}
            />
          </Suspense>
        )}
      </div>
    </TranscriptReachChromeContext.Provider>
  );
}
