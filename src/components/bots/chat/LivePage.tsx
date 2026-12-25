import { useState } from 'react';
import { useBot } from '../../../features/bot/bot';
import { useStoreSelector } from '../../../hooks/useStore';
import { useBrowserHost } from '../../../lib/browserHost';
import { browserStepLabel, browserToolOf } from '../../../lib/browserTools';
import { setBrowserControl } from '../../../lib/commands';
import { BrowserScreen } from '../../agent-screen/BrowserScreen';
import { BrowserCard } from '../kit/BrowserCards';
import { showPage } from './botUi';

/** The bot's page, once it has worked on it in the turn under way. Words of its own in between do not end that. */
export function useLivePage(chat: string | undefined): string | null {
  const busy = useBot((state) => state.snapshot?.home.busy ?? false);
  const onPage = useBot((state) =>
    state.homeLive.some((row) => row.kind === 'tool_call' && browserToolOf(row.toolName)),
  );
  const [browsing, setBrowsing] = useState(false);
  if (browsing !== busy && (!busy || onPage)) setBrowsing(busy);
  const page = useStoreSelector((state) =>
    chat && chat in state.browsers ? state.browsers[chat] : undefined,
  );
  const beside = useBrowserHost().slot?.browserSessionId === page?.browserSessionId;
  return chat && browsing && page?.url && !page.userControl && !beside ? chat : null;
}

/** Its page in the chat, live, until you open it beside the chat or take it. */
export function LivePage({ chat }: { chat: string }) {
  const page = useStoreSelector((state) =>
    chat in state.browsers ? state.browsers[chat] : undefined,
  );
  const now = useBot((state) => browserStepLabel(state.homeLive));
  // Steps follow each other in a blink, so the last one stays until the next.
  const [step, setStep] = useState(now);
  if (now !== null && now !== step) setStep(now);
  if (!page) return null;
  const open = () => {
    showPage({ kind: 'browser', chat });
  };
  return (
    <BrowserCard
      url={page.url}
      step={step}
      page={<BrowserScreen key={page.browserSessionId} browser={page} />}
      onOpen={open}
      onTakeControl={() => {
        setBrowserControl(chat, true);
        open();
      }}
    />
  );
}
