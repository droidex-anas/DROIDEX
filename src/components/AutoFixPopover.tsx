import { useState, type ReactNode, type RefObject } from 'react';
import type { PrAutoFixWatch } from '@droidex/protocol';
import { bridge } from '../lib/bridge';
import { openExternal } from '../lib/onboarding';
import { Button } from './ui/Button';
import { Popover } from './ui/Popover';

export default function AutoFixPopover({
  anchorRef,
  onClose,
  watch,
  prUrl,
  children,
}: {
  anchorRef: RefObject<HTMLButtonElement | null>;
  onClose: () => void;
  watch?: PrAutoFixWatch;
  prUrl: string;
  children: ReactNode;
}) {
  const [pending, setPending] = useState<PrAutoFixWatch>();
  const checking =
    !!pending &&
    watch?.enabled &&
    watch.status !== 'paused' &&
    pending.lastCheckedAt === watch.lastCheckedAt &&
    pending.lastError === watch.lastError;
  return (
    <Popover anchorRef={anchorRef} open onClose={onClose} label="Auto-fix PR" width={288}>
      <div className="flex flex-col gap-2 p-3">
        {children}
        {watch?.pausedReason && <div className="text-caption text-muted">{watch.pausedReason}</div>}
        {watch?.lastTriggerSummary && (
          <div className="break-words text-body text-secondary">{watch.lastTriggerSummary}</div>
        )}
        {watch?.enabled && (
          <div className="flex items-center justify-between gap-2">
            <span className="text-caption tabular-nums text-muted">
              {watch.lastCheckedAt
                ? `Checked ${new Date(watch.lastCheckedAt).toLocaleTimeString()}`
                : 'Not checked yet'}
            </span>
            <Button
              size="sm"
              variant="ghost"
              aria-label="Check now"
              loading={checking}
              busy={checking}
              onClick={() => {
                if (bridge.send({ type: 'pr_autofix.check', appSessionId: watch.appSessionId }))
                  setPending(watch);
              }}
            >
              Check now
            </Button>
          </div>
        )}
        <Button
          size="sm"
          variant="ghost"
          className="self-start"
          title={prUrl}
          onClick={() => {
            void openExternal(prUrl);
          }}
        >
          Open PR
        </Button>
      </div>
    </Popover>
  );
}
