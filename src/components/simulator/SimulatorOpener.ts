import { useEffect } from 'react';
import type { TranscriptEvent } from '@droidex/protocol';
import { useStoreApi, useStoreDispatch } from '../../hooks/useStore';
import { isChatHidden, type ChatMetadataMap } from '../../lib/chatMetadata';
import { chatsWithSimulator, onSimulatorState, simulatorApi } from '../../lib/simulator';
import type { UtilityPanelState } from '../../lib/utilityPanel';
import { dropDesignMarks } from '../browser/designMarks';

// What an agent asks of its own agents is in the chat's transcript as well.
const isUserPrompt = ({ author, role }: TranscriptEvent) => author === 'user' && role === 'primary';

const hasSimulatorOpen = (panel: UtilityPanelState | undefined) =>
  panel?.open === true && panel.tabs.some(({ tool }) => tool === 'simulator');

/**
 * Opens the Simulator pane in a chat whose agent runs or attaches one. It does so
 * once for each of the user's prompts, so a pane they close stays closed until
 * they write again. A chat that is archived or deleted lets go of its simulator,
 * and one whose simulator went to another chat loses its marks with it.
 */
export default function SimulatorOpener(): null {
  const store = useStoreApi();
  const dispatch = useStoreDispatch();
  useEffect(() => {
    const opens = new Map<string, number>();
    const devices = new Map<string, string | undefined>();
    // The prompt a chat's pane has been opened or closed for already.
    const settledFor = new Map<string, string>();
    const promptOf = (appSessionId: string) => {
      const { transcripts } = store.getState();
      return appSessionId in transcripts
        ? (transcripts[appSessionId].findLast(isUserPrompt)?.id ?? '')
        : '';
    };

    const stopOpening = onSimulatorState(({ appSessionId, agentOpened, device }) => {
      const before = devices.get(appSessionId);
      devices.set(appSessionId, device?.udid);
      if (before && before !== device?.udid) dropDesignMarks(appSessionId, 'simulator');
      if (agentOpened <= (opens.get(appSessionId) ?? 0)) return;
      opens.set(appSessionId, agentOpened);
      const prompt = promptOf(appSessionId);
      if (settledFor.get(appSessionId) === prompt) return;
      settledFor.set(appSessionId, prompt);
      dispatch({ type: 'OPEN_UTILITY_TOOL', tool: 'simulator', appSessionId });
    });

    let { utilityPanels: panels, chatMetadata } = store.getState();
    const noteClosed = (next: Partial<typeof panels>) => {
      for (const [appSessionId, panel] of Object.entries(panels))
        if (hasSimulatorOpen(panel) && !hasSimulatorOpen(next[appSessionId]))
          settledFor.set(appSessionId, promptOf(appSessionId));
    };
    const detachHidden = (chats: Partial<ChatMetadataMap>) => {
      for (const appSessionId of chatsWithSimulator())
        if (isChatHidden(chats[appSessionId])) void simulatorApi()?.detach(appSessionId);
    };
    const stopFollowing = store.subscribe(() => {
      const next = store.getState();
      if (next.utilityPanels !== panels) noteClosed(next.utilityPanels);
      if (next.chatMetadata !== chatMetadata) detachHidden(next.chatMetadata);
      ({ utilityPanels: panels, chatMetadata } = next);
    });

    return () => {
      stopOpening();
      stopFollowing();
    };
  }, [dispatch, store]);
  return null;
}
