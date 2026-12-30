import { Gauge } from '@droidex/icons';
import { useRef, useState, type RefObject } from 'react';
import { Popover } from '../ui/Popover';
import { Tooltip } from '../ui/Tooltip';
import { planLimits, type AccountUsage } from './accounts';
import { useBotStatus } from './botStatus';
import { recallUsage } from './lastKnown';
import { UsageList } from './UsageList';
import { UsageRing } from './UsageRing';

recallUsage();

/** How much of your plans is used on average, or undefined while none can be read. */
function averageUsed(usage: AccountUsage[]): number | undefined {
  const used = usage.flatMap(({ pools }) => planLimits(pools[0]).main.usedPercent ?? []);
  if (used.length === 0) return undefined;
  return used.reduce((sum, percent) => sum + percent, 0) / used.length;
}

async function readAgain() {
  // The client stays out of the first load.
  const { bot } = await import('../../features/bot/bot');
  await bot.refresh();
}

/** No wider than reads well, however wide the sidebar is. */
const CARD_MAX_PX = 340;

/**
 * What is used of your plans, wherever you are in the app: one ring for all of
 * them at the end of the profile line, amber once any is at its limit, and
 * every account a press away. Its place never empties: it shows the last
 * reading until the next, and a gauge before the first.
 */
export function SidebarUsage({ lineRef }: { lineRef: RefObject<HTMLDivElement | null> }) {
  const { loaded, met, name, usage, share } = useBotStatus();
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const used = averageUsed(usage);
  const average = used === undefined ? undefined : `${String(Math.round(used))}% on average`;
  const atLimit = usage.some(({ pools }) => pools.some(({ state }) => state === 'at-line'));
  const label = average ? `Usage · ${average}` : 'Usage';
  return (
    <>
      <Tooltip label={label} disabled={open}>
        <button
          ref={button}
          type="button"
          aria-label={label}
          aria-haspopup="dialog"
          aria-expanded={open}
          onClick={() => {
            setOpen(!open);
            if (!open) readAgain().catch(() => undefined);
          }}
          className="flex size-control-md shrink-0 items-center justify-center rounded-md transition-colors duration-quick hover:bg-elevated aria-expanded:bg-elevated"
        >
          {used === undefined ? (
            <Gauge className="size-icon-md text-muted" aria-hidden="true" />
          ) : (
            <UsageRing used={used} atLine={atLimit} className="size-icon-md" />
          )}
        </button>
      </Tooltip>
      <Popover
        open={open}
        onClose={() => {
          setOpen(false);
        }}
        anchorRef={button}
        alignRef={lineRef}
        label="Usage"
        placement="top-end"
        width={Math.min(CARD_MAX_PX, lineRef.current?.offsetWidth ?? CARD_MAX_PX)}
        className="p-1.5"
      >
        <p className="flex justify-between gap-3 px-2 pb-1 pt-1.5 text-label text-muted">
          <span className="shrink-0">{label}</span>
          {met && share < 100 && (
            <span className="truncate">
              {name} stops at {share}%
            </span>
          )}
        </p>
        {usage.length > 0 ? (
          <UsageList usage={usage} share={share} />
        ) : (
          <p className="px-2 pb-2 pt-1 text-body text-muted">
            {loaded
              ? 'No agent here reports a plan limit. Sign in to one to see how much of it is used.'
              : 'Reading what is used of your plans…'}
          </p>
        )}
      </Popover>
    </>
  );
}
