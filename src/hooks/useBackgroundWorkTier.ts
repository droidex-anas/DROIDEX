import { useEffect, useRef, useState } from 'react';

import { useDocumentVisible } from './useDocumentVisible';
import { useStoreDispatch, useStoreSelector } from './useStore';
import { chatsOnScreen, sameEntries } from '../features/tabs/tabStrip';
import { useBotHomeChat } from '../components/bots/botStatus';
import { bridge } from '../lib/bridge';
import { setBackgroundWork } from '../lib/commands';
import { resolveBackgroundWorkTier, type BackgroundWorkTier } from '../lib/backgroundWork';
import {
  desktopPowerTier,
  isRemoteClient,
  onDesktopMemoryPressure,
  onDesktopPowerTier,
} from '../lib/desktop';
import type { DesktopPowerTierSnapshot } from '../lib/desktopContract';

interface SentBackgroundWork {
  tier: BackgroundWorkTier;
  focused: string | null;
  visible: string[];
}

type PowerState = Pick<DesktopPowerTierSnapshot, 'windowVisible' | 'onBattery'>;

const VISIBLE_ON_MAINS: PowerState = { windowVisible: true, onBattery: false };

export function useBackgroundWorkTier(): void {
  const documentVisible = useDocumentVisible();
  const botChat = useBotHomeChat() ?? null;
  const activeAppSessionId = useStoreSelector((state) =>
    state.chatsCovered ? botChat : state.activeAppSessionId,
  );
  // Sorted so that rearranging tiles is not a change in what is on screen.
  const visibleAppSessionIds = useStoreSelector(
    (state) => (state.chatsCovered ? (botChat ? [botChat] : []) : [...chatsOnScreen(state)].sort()),
    sameEntries,
  );
  const focusedAppSessionId =
    activeAppSessionId && visibleAppSessionIds.includes(activeAppSessionId)
      ? activeAppSessionId
      : null;
  const connected = useStoreSelector((state) => state.connection === 'connected');
  const dispatch = useStoreDispatch();
  const [power, setPower] = useState<PowerState>(VISIBLE_ON_MAINS);
  const lastSent = useRef<SentBackgroundWork | null>(null);

  // Power and memory pressure come from the desktop host, not the sidecar, so
  // they stay current across reconnects and apart from every tile gesture.
  useEffect(() => {
    let disposed = false;
    void desktopPowerTier().then((snapshot) => {
      if (!disposed && snapshot) setPower(snapshot);
    });
    const stopPower = onDesktopPowerTier(setPower);
    const stopPressure = onDesktopMemoryPressure(() => {
      dispatch({ type: 'MEMORY_PRESSURE' });
    });
    return () => {
      disposed = true;
      stopPower();
      stopPressure();
    };
  }, [dispatch]);

  // A sidecar that was replaced, or missed a report while the socket was closed.
  useEffect(
    () =>
      bridge.onReconnected(() => {
        const sent = lastSent.current;
        if (sent) setBackgroundWork(sent.tier, sent.focused, sent.visible);
      }),
    [],
  );

  useEffect(() => {
    // The sidecar keeps one background-work report, and the laptop window owns it.
    if (!connected || isRemoteClient()) {
      lastSent.current = null;
      return;
    }
    const tier = resolveBackgroundWorkTier({
      windowVisible: power.windowVisible,
      documentVisible,
      onBattery: power.onBattery,
    });
    const sent = lastSent.current;
    if (
      sent?.tier === tier &&
      sent.focused === focusedAppSessionId &&
      sameEntries(sent.visible, visibleAppSessionIds)
    ) {
      return;
    }
    lastSent.current = { tier, focused: focusedAppSessionId, visible: visibleAppSessionIds };
    setBackgroundWork(tier, focusedAppSessionId, visibleAppSessionIds);
  }, [connected, documentVisible, focusedAppSessionId, power, visibleAppSessionIds]);
}
