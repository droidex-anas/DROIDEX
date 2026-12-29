import { useEffect, useMemo, useState } from 'react';
import {
  parseNativeSessionLookup,
  type NativeSessionCandidate,
  type ParsedNativeSessionLookup,
} from '@droidex/protocol';
import { formatCheckedHarnesses, listNativeSessions } from '../lib/nativeSessionImport';

const NO_CANDIDATES: NativeSessionCandidate[] = [];

/** The sessions on this computer that a pasted session ID or resume command names. */
export function useNativeSessionLookup(query: string): {
  /** Null when the query is ordinary words. */
  lookup: ParsedNativeSessionLookup | null;
  pending: boolean;
  candidates: NativeSessionCandidate[];
  /** Why there are none. */
  message?: string;
} {
  const lookup = useMemo(() => parseNativeSessionLookup(query), [query]);
  const [answer, setAnswer] = useState<{
    query: string;
    candidates: NativeSessionCandidate[];
    message?: string;
  }>();

  useEffect(() => {
    if (!lookup) return;
    let isStale = false;
    const settle = (candidates: NativeSessionCandidate[], message?: string) => {
      if (!isStale) setAnswer({ query, candidates, message });
    };
    listNativeSessions(
      { ...(lookup.provider ? { provider: lookup.provider } : {}), query },
      ({ sessions }) => {
        if (sessions.length > 0) settle(sessions);
      },
    )
      .then(({ sessions, exactLookup }) => {
        settle(
          sessions,
          exactLookup &&
            `No session “${exactLookup.nativeSessionId}” in ${formatCheckedHarnesses(exactLookup.checkedProviders)}`,
        );
      })
      .catch((err: unknown) => {
        settle([], err instanceof Error ? err.message : 'Could not look up this session.');
      });
    return () => {
      isStale = true;
    };
  }, [lookup, query]);

  const current = lookup && answer?.query === query ? answer : undefined;
  return {
    lookup,
    pending: lookup !== null && !current,
    candidates: current?.candidates ?? NO_CANDIDATES,
    message: current?.message,
  };
}
