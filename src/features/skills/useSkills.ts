import { useCallback, useEffect, useRef, useState } from 'react';
import type { ProviderKind, SkillCatalog, SkillCopy } from '@droidex/protocol';

import { bridge } from '../../lib/bridge';
import { listEverySkill, shareSkill, switchSkill } from '../../lib/commands';
import { pushToast } from '../../lib/toast';
import { SHARED_FOLDER } from './skillList';

let requestSequence = 0;
const nextRequestId = () => `skills-${Date.now().toString(36)}-${String(++requestSequence)}`;
const UNCONFIRMED_CHANGE =
  'The agent runtime restarted before confirming this change. The list shows its current state.';

export interface SkillRequests {
  catalog?: SkillCatalog;
  isLoading: boolean;
  /** The id of the copy being shared. */
  copying?: string;
  error?: string;
  refresh: () => void;
  onSwitch: (skillName: string, harnesses: ProviderKind[], enabled: boolean) => void;
  onShare: (skillName: string, copy: SkillCopy) => void;
}

/** The skills on disk for this folder, and the two changes the page can make. */
export function useSkills(cwd: string | undefined): SkillRequests {
  const [catalog, setCatalog] = useState<SkillCatalog>();
  const [isLoading, setIsLoading] = useState(true);
  const [copying, setCopying] = useState<string>();
  const [error, setError] = useState<string>();
  // What each request still waiting for an answer shows once it succeeds.
  const waiting = useRef(new Map<string, { isChange: boolean; done?: string }>());

  const start = useCallback(
    (send: (requestId: string) => void, request: { isChange: boolean; done?: string }) => {
      const requestId = nextRequestId();
      waiting.current.set(requestId, request);
      send(requestId);
    },
    [],
  );
  const list = useCallback(() => {
    setIsLoading(true);
    start(
      (requestId) => {
        listEverySkill(requestId, cwd);
      },
      { isChange: false },
    );
  }, [cwd, start]);

  useEffect(() => {
    const requests = waiting.current;
    const unsubscribe = bridge.subscribe((event) => {
      if (event.type !== 'mcp.catalog' && event.type !== 'mcp.error') return;
      const request = requests.get(event.requestId);
      if (!request) return;
      requests.delete(event.requestId);
      if (![...requests.values()].some(({ done }) => done)) setCopying(undefined);
      if (![...requests.values()].some(({ isChange }) => !isChange)) setIsLoading(false);
      if (event.type === 'mcp.error') {
        if (!request.isChange) {
          setError(event.message);
          return;
        }
        // The row it is about can be far from the top of the page, and what
        // the page shows may be out of date.
        pushToast(event.message, 'error');
        list();
        return;
      }
      if (request.done) pushToast(request.done, 'success');
      // The sidecar answers in order, so each answer has every change before it.
      setCatalog(event.skills);
    });
    // A replaced sidecar never answers what the old one was handling.
    const unsubscribeReplaced = bridge.subscribeRuntimeReplaced((_, resentRequestIds) => {
      const lost = [...requests].filter(([requestId]) => !resentRequestIds.has(requestId));
      for (const [requestId] of lost) requests.delete(requestId);
      setCopying(undefined);
      if (lost.some(([, { isChange }]) => isChange)) pushToast(UNCONFIRMED_CHANGE, 'warning');
      list();
    });
    setCatalog(undefined);
    setError(undefined);
    setCopying(undefined);
    list();
    return () => {
      unsubscribe();
      unsubscribeReplaced();
      requests.clear();
    };
  }, [cwd, list]);

  return {
    catalog,
    isLoading,
    copying,
    error,
    refresh: () => {
      setError(undefined);
      list();
    },
    onSwitch: (skillName, harnesses, enabled) => {
      setError(undefined);
      start(
        (requestId) => {
          switchSkill(requestId, { skillName, harnesses, enabled }, cwd);
        },
        { isChange: true },
      );
    },
    onShare: (skillName, { id, places }) => {
      setError(undefined);
      setCopying(id);
      start(
        (requestId) => {
          shareSkill(requestId, { skillPath: places[0].path, copyId: id }, cwd);
        },
        { isChange: true, done: `Copied ${skillName} to ${SHARED_FOLDER}` },
      );
    },
  };
}
