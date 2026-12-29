import { Gauge } from '@droidex/icons';
import { useRef, useState, type RefObject } from 'react';
import { PROVIDER_LABELS, PROVIDER_MARKS } from '../../features/providers/providerIdentity';
import { ModelIcon } from '../ModelIcon';
import { Popover } from '../ui/Popover';
import { Tooltip } from '../ui/Tooltip';
import { cn } from '../ui/cn';
import type { AccountUsage } from './accounts';
import { useBotStatus } from './botStatus';
import { recallUsage } from './lastKnown';
import { UsageList } from './UsageList';
import { UsageRing } from './UsageRing';

recallUsage();

/** The account with the most room left, for each agent that shows what it used. */
function roomiest(usage: AccountUsage[]): AccountUsage[] {
  const best = new Map<string, AccountUsage>();
  for (const account of usage) {
    const used = account.pools[0].usedPercent;
    if (used === undefined) continue;
    const other = best.get(account.provider)?.pools[0].usedPercent;
    if (other === undefined || used < other) best.set(account.provider, account);
  }
  return [...best.values()];
}

async function readAgain() {
  // The client stays out of the first load.
  const { bot } = await import('../../features/bot/bot');
  await bot.refresh();
}

/** No wider than reads well, however wide the sidebar is. */
const CARD_MAX_PX = 340;

/**
 * What is used of your plans, wherever you are in the app: a ring for each
 * agent at the end of the profile line, and every account a press away. Its
 * place never empties: it shows the last reading until the next, and a gauge
 * before the first.
 */
export function SidebarUsage({ lineRef }: { lineRef: RefObject<HTMLDivElement | null> }) {
  const { loaded, met, name, usage, share } = useBotStatus();
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const rings = roomiest(usage);
  const spoken = rings.map(
    ({ provider, pools }) =>
      `${PROVIDER_LABELS[provider]} ${String(Math.round(pools[0].usedPercent ?? 0))}% used`,
  );
  return (
    <>
      <Tooltip label="Usage" disabled={open}>
        <button
          ref={button}
          type="button"
          aria-label={spoken.length > 0 ? `Usage: ${spoken.join(', ')}` : 'Usage'}
          aria-haspopup="dialog"
          aria-expanded={open}
          onClick={() => {
            setOpen(!open);
            if (!open) readAgain().catch(() => undefined);
          }}
          className={cn(
            'flex h-control-md shrink-0 items-center rounded-md px-2 transition-colors duration-quick hover:bg-elevated aria-expanded:bg-elevated',
            // Many rings close up, to leave the name beside them its room.
            rings.length > 4 ? 'gap-1' : 'gap-2',
          )}
        >
          {rings.length === 0 && <Gauge className="size-icon-md text-muted" aria-hidden="true" />}
          {rings.map(({ id, provider, pools: [plan] }) => (
            <UsageRing
              key={id}
              used={plan.usedPercent}
              atLine={plan.state === 'at-line'}
              className="size-icon-md"
            >
              <ModelIcon provider={PROVIDER_MARKS[provider]} size={9} />
            </UsageRing>
          ))}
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
          Usage
          {met && share < 100 && (
            <span className="truncate">
              {name} stops at {share}%
            </span>
          )}
        </p>
        {usage.length > 0 ? (
          <UsageList usage={usage} />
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
