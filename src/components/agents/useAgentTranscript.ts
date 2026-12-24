import { useEffect, useRef } from 'react';
import type { TranscriptEvent } from '@droidex/protocol';
import type { ChildHistoryState, ChildSessionInfo } from '../../hooks/storeChildSession';
import { lookupChild, lookupRecord } from '../../hooks/storeLookup';
import { shallowEqual, useStoreDispatch, useStoreSelector } from '../../hooks/useStore';
import { loadChildHistory, watchChildHistory } from '../../lib/commands';
import type { TranscriptMutation } from '../../lib/transcriptMutation';
import { transcriptRehydrationLimit } from '../../lib/transcriptStoreMemory';

const EMPTY_TRANSCRIPT: TranscriptEvent[] = [];
const AGENT_HISTORY_PAGE_EVENTS = 240;

/** The conversation of the agent being read: loaded once, watched for as long as
    it is open, and paged back on request. */
export function useAgentTranscript(agent: ChildSessionInfo): {
  // The parent transcript: an agent's events are interleaved into it by source.
  transcript: TranscriptEvent[];
  transcriptMutation: TranscriptMutation | undefined;
  history: ChildHistoryState | undefined;
  retry: () => void;
  loadEarlier: () => void;
} {
  const { parentAppSessionId, childSessionId, transcriptAvailable } = agent;
  const dispatch = useStoreDispatch();
  const { connected, transcript, transcriptMutation, history } = useStoreSelector(
    (state) => ({
      connected: state.connection === 'connected',
      transcript: lookupRecord(state.transcripts, parentAppSessionId) ?? EMPTY_TRANSCRIPT,
      transcriptMutation: lookupRecord(state.transcriptMutations, parentAppSessionId),
      history: lookupChild(state.childHistory, parentAppSessionId, childSessionId),
    }),
    shallowEqual,
  );

  // Covers effect replay until the store records the request as loading.
  const requested = useRef(false);
  useEffect(() => {
    if (
      !transcriptAvailable ||
      history?.isLoaded ||
      history?.status === 'failed' ||
      history?.status === 'loading'
    ) {
      requested.current = false;
      return;
    }
    if (requested.current) return;
    requested.current = true;
    dispatch({ type: 'CHILD_HISTORY_LOADING', parentAppSessionId, childSessionId });
    loadChildHistory(
      parentAppSessionId,
      childSessionId,
      undefined,
      transcriptRehydrationLimit(history),
    );
  }, [parentAppSessionId, childSessionId, transcriptAvailable, history, dispatch]);

  useEffect(() => {
    if (!connected || !transcriptAvailable) return;
    const requestId = crypto.randomUUID();
    const target = { parentAppSessionId, childSessionId, limit: AGENT_HISTORY_PAGE_EVENTS };
    if (!watchChildHistory(requestId, target)) return;
    return () => {
      watchChildHistory(requestId, null);
    };
  }, [connected, parentAppSessionId, childSessionId, transcriptAvailable]);

  return {
    transcript,
    transcriptMutation,
    history,
    retry: () => {
      dispatch({ type: 'CHILD_HISTORY_LOADING', parentAppSessionId, childSessionId });
      loadChildHistory(parentAppSessionId, childSessionId);
    },
    loadEarlier: () => {
      if (!history?.olderCursor || history.isLoadingOlder) return;
      dispatch({ type: 'CHILD_HISTORY_LOADING_OLDER', parentAppSessionId, childSessionId });
      loadChildHistory(
        parentAppSessionId,
        childSessionId,
        history.olderCursor,
        AGENT_HISTORY_PAGE_EVENTS,
      );
    },
  };
}
