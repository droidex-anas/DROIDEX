import { Fragment, useEffect, useState } from 'react';
import { agentName } from '@droidex/protocol';
import { PROVIDER_LABELS } from '../../features/providers/providerIdentity';
import { useStoreSelector } from '../../hooks/useStore';
import {
  onNativeBrowserAgentPoint,
  onNativeBrowserAgentTouch,
  type NativeBrowserAgentPoint,
  type NativeBrowserAgentTouch,
} from '../../lib/nativeBrowser';
import { AgentCursor } from '../AgentCursor';
import { useBotStatus } from '../bots/botStatus';

// As long as the cursor over the user's apps stays after its last move.
const REST_MS = 6000;

const px = (length: number) => `${String(length)}px`;

/**
 * The agent's cursor over a page, in the pane or in the chat, with the ring of
 * its press and an outline of what it acts on. The app draws it above the page,
 * so it is never part of the page or of the agent's screenshots. It follows the
 * agent whether the pane shows the page or not, and draws only when it does.
 */
export function BrowserAgentCursor({
  browserSessionId,
  scale,
  shown,
}: {
  browserSessionId: string;
  /** How large the page is drawn. */
  scale: number;
  shown: boolean;
}) {
  const [point, setPoint] = useState<NativeBrowserAgentPoint | null>(null);
  const [resting, setResting] = useState(false);

  useEffect(() => {
    let rest: ReturnType<typeof setTimeout> | undefined;
    const stop = onNativeBrowserAgentPoint((next) => {
      if (next.browserSessionId !== browserSessionId) return;
      setPoint(next);
      setResting(false);
      clearTimeout(rest);
      rest = setTimeout(() => {
        setResting(true);
      }, REST_MS);
    });
    return () => {
      clearTimeout(rest);
      stop();
    };
  }, [browserSessionId]);

  if (!point || !shown) return null;
  return (
    <div
      aria-hidden
      className="agent-cursor-layer pointer-events-none absolute inset-0 overflow-hidden"
      data-resting={resting}
    >
      <AgentTouch browserSessionId={browserSessionId} scale={scale} />
      <NamedCursor browserSessionId={browserSessionId} point={point} scale={scale} />
    </div>
  );
}

function NamedCursor({
  browserSessionId,
  point,
  scale,
}: {
  browserSessionId: string;
  point: NativeBrowserAgentPoint;
  scale: number;
}) {
  const bot = useBotStatus();
  const name = useStoreSelector(({ browsers, sessions }) => {
    const its = bot.chat && bot.chat in browsers ? browsers[bot.chat] : undefined;
    if (its?.browserSessionId === browserSessionId) return bot.name;
    const chats = Object.values(sessions);
    const chat = chats.find(
      ({ appSessionId: id }) =>
        id in browsers && browsers[id].browserSessionId === browserSessionId,
    );
    return chat ? agentName(chat, chats, PROVIDER_LABELS[chat.provider]) : 'Agent';
  });
  return (
    <AgentCursor
      x={px(point.x * scale)}
      y={px(point.y * scale)}
      look={point.look ?? 'droidex'}
      name={name}
    />
  );
}

/** The ring of a press and the outline of what is pressed or filled, once each. */
function AgentTouch({ browserSessionId, scale }: { browserSessionId: string; scale: number }) {
  const [touch, setTouch] = useState<(NativeBrowserAgentTouch & { count: number }) | null>(null);

  useEffect(
    () =>
      onNativeBrowserAgentTouch((next) => {
        if (next.browserSessionId === browserSessionId)
          setTouch((before) => ({ ...next, count: (before?.count ?? 0) + 1 }));
      }),
    [browserSessionId],
  );

  if (!touch) return null;
  const { box, x, y, isPress, count } = touch;
  return (
    // A new key plays them again.
    <Fragment key={count}>
      {box && (
        <span
          className="agent-cursor-outline absolute"
          style={{
            left: px(box.x * scale),
            top: px(box.y * scale),
            width: px(box.width * scale),
            height: px(box.height * scale),
          }}
        />
      )}
      {isPress && (
        <span
          className="agent-cursor-press absolute"
          style={{ left: px(x * scale), top: px(y * scale) }}
        />
      )}
    </Fragment>
  );
}
