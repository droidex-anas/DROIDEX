import { useRef, useState } from 'react';
import { githubPrUrl, type PrAutoFixWatch } from '@droidex/protocol';
import { useStoreSelector } from '../hooks/useStore';
import { bridge } from '../lib/bridge';
import type { ChatPullRequest } from '../lib/chatMetadata';
import { prKind } from '../lib/github';
import { PrStateIcon } from './environment/GithubIcons';
import { Switch } from './Switch';
import { Button } from './ui/Button';
import { Popover } from './ui/Popover';

function watchLabel(watch: PrAutoFixWatch | undefined) {
  if (!watch?.enabled) return 'Off';
  if (watch.status === 'paused')
    return `Paused (${String(watch.wakesUsed)}/${String(watch.maxWakes)})`;
  if (watch.lastError) return watch.lastError;
  if (watch.status === 'fixing') return 'Fixing…';
  return watch.lastCheckedAt ? 'Watching CI & comments' : 'Checking…';
}

type Link = Pick<ChatPullRequest, 'url' | 'number' | 'state' | 'isDraft' | 'checks'>;

export function AutoFixPr({
  appSessionId,
  pr,
  surface,
}: {
  appSessionId: string;
  pr?: Link;
  surface: 'header' | 'panel' | 'toolbar';
}) {
  const active = useStoreSelector((state) => state.prAutoFixWatches[appSessionId]);
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [checking, setChecking] = useState<PrAutoFixWatch>();
  const target =
    surface === 'header' &&
    active?.enabled &&
    active.prState === 'OPEN' &&
    active.prUrl &&
    active.prNumber &&
    active.prUrl !== pr?.url
      ? { url: active.prUrl, number: active.prNumber, state: 'OPEN', isDraft: false, checks: null }
      : pr;
  if (target?.state.toUpperCase() !== 'OPEN' || !githubPrUrl.test(target.url)) return null;
  const { url, number } = target;
  const watch = active?.prUrl === url ? active : undefined;
  if (watch?.prState === 'CLOSED' || watch?.prState === 'MERGED') return null;
  const paused = watch?.status === 'paused';
  const label = watchLabel(watch);
  const set = (enabled: boolean, resetCap = false) =>
    bridge.send({
      type: 'pr_autofix.set',
      appSessionId,
      enabled,
      prUrl: url,
      prNumber: number,
      resetCap,
    });
  const row = (
    <div className="no-drag flex min-h-control-sm items-center gap-2">
      <div className="min-w-0 flex-1">
        <div className="whitespace-nowrap text-label text-secondary">Auto-fix PR</div>
        {surface !== 'toolbar' && (
          <div className="text-caption tabular-nums text-muted" role="status">
            {label}
          </div>
        )}
      </div>
      {paused && (
        <Button variant="ghost" size="sm" onClick={() => set(true, true)}>
          Resume
        </Button>
      )}
      <Switch
        label={`Auto-fix PR #${String(number)}: ${label}`}
        checked={!!watch?.enabled}
        onChange={(enabled) => set(enabled)}
      />
    </div>
  );
  if (surface === 'panel') return <div className="px-3 py-2">{row}</div>;
  if (surface === 'toolbar') return row;
  return (
    <>
      <Button
        ref={anchor}
        variant="ghost"
        size="sm"
        className="no-drag shrink-0 tabular-nums"
        aria-expanded={open}
        aria-label={`PR #${String(number)}, Auto-fix PR: ${label}`}
        icon={<PrStateIcon kind={prKind(target)} size={14} checks={target.checks} />}
        onClick={() => {
          setOpen(!open);
        }}
      >
        #{number}
      </Button>
      <Popover
        anchorRef={anchor}
        open={open}
        onClose={() => {
          setOpen(false);
        }}
        label="Auto-fix PR"
        width={288}
      >
        <div className="flex flex-col gap-2 p-3">
          {row}
          {watch?.pausedReason && (
            <div className="text-caption text-muted">{watch.pausedReason}</div>
          )}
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
                loading={checking === watch}
                onClick={() => {
                  if (bridge.send({ type: 'pr_autofix.check', appSessionId })) setChecking(watch);
                }}
              >
                Check now
              </Button>
            </div>
          )}
        </div>
      </Popover>
    </>
  );
}
