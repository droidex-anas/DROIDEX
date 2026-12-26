import { useEffect } from 'react';
import { useStoreSelector } from '../../hooks/useStore';
import { reportDrafting } from '../../lib/commands';

/**
 * The guess at what this chat is sent next, while its composer is free to show
 * one. Says when a draft begins and ends, and again when a sidecar announces
 * its settings to a new connection, so no guess is made for a composer that
 * already holds something.
 */
export function usePromptPrediction(
  appSessionId: string | null,
  composer: { drafting: boolean; free: boolean },
  /** The switch it goes by: Bot's chat has its own. */
  setting: 'predictions' | 'botPredictions' = 'predictions',
): string | undefined {
  const { drafting, free } = composer;
  const settings = useStoreSelector((state) => state.suggestionSettings);
  const prediction = useStoreSelector((state) =>
    appSessionId ? state.promptPredictions[appSessionId] : undefined,
  );
  useEffect(() => {
    if (!settings?.[setting] || !appSessionId || !drafting) return;
    reportDrafting(appSessionId, true);
    // Only the composer that began a draft ends it: another window may hold one.
    return () => {
      reportDrafting(appSessionId, false);
    };
  }, [settings, setting, appSessionId, drafting]);
  return free && !drafting ? prediction : undefined;
}
