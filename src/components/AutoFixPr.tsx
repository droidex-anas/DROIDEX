import { lazy, Suspense, useRef, useState } from 'react';
import { canonicalPrUrl, githubPrUrl, type PrAutoFixWatch } from '@droidex/protocol';
import { GitPullRequest } from '@droidex/icons';
import { useStoreSelector } from '../hooks/useStore';
import { bridge } from '../lib/bridge';
import type { ChatPullRequest } from '../lib/chatMetadata';
import { prKind } from '../lib/github';
import { PrStateIcon } from './environment/GithubIcons';
import { Switch } from './Switch';
import { Button } from './ui/Button';

const AutoFixPopover = lazy(() => import('./AutoFixPopover'));

const WATCHING = 'Watching CI & comments';

function watchLabel(watch: PrAutoFixWatch | undefined) {
  if (!watch?.enabled) return 'Off';
  if (watch.status === 'paused')
    return `Paused (${String(watch.wakesUsed)}/${String(watch.maxWakes)})`;
  if (watch.lastError) return watch.lastError;
  if (watch.status === 'fixing') return 'Fixing…';
  return watch.lastCheckedAt ? WATCHING : 'Checking…';
}

// A card names what Auto-fix does until there is more to say than that it watches.
function cardWords(label: string) {
  const quiet = label === 'Off' || label === WATCHING;
  return {
    name: 'Auto-fix',
    line: quiet ? 'Watches checks and review comments and fixes what fails' : label,
  };
}

type Link = Pick<ChatPullRequest, 'url' | 'number' | 'isDraft' | 'checks'> & {
  state: string | undefined;
};

export function AutoFixPr({
  appSessionId,
  pr,
  surface,
  keepPr = false,
}: {
  appSessionId: string;
  pr?: Link;
  surface: 'header' | 'panel' | 'toolbar' | 'card';
  /** The caller chose this PR, so a watch on another PR does not take its place. */
  keepPr?: boolean;
}) {
  const active = useStoreSelector((state) => state.prAutoFixWatches[appSessionId]);
  // A watch stores its URL lowercased; a chat's link keeps the owner's casing.
  const watches = (url: string | undefined) =>
    !!active?.prUrl && !!url && canonicalPrUrl(active.prUrl) === canonicalPrUrl(url);
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const target =
    surface === 'header' &&
    !keepPr &&
    active?.enabled &&
    active.prState === 'OPEN' &&
    active.prUrl &&
    active.prNumber &&
    !watches(pr?.url)
      ? { url: active.prUrl, number: active.prNumber, state: 'OPEN', isDraft: false, checks: null }
      : pr;
  if (
    !target ||
    (target.state !== undefined && target.state.toUpperCase() !== 'OPEN') ||
    !githubPrUrl.test(target.url)
  )
    return null;
  const { url, number, state } = target;
  const watch = watches(url) ? active : undefined;
  const paused = watch?.status === 'paused';
  const label = watchLabel(watch);
  const words = surface === 'card' ? cardWords(label) : { name: 'Auto-fix PR', line: label };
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
        <div className="whitespace-nowrap text-label text-secondary">{words.name}</div>
        {surface !== 'toolbar' && (
          <div className="text-caption tabular-nums text-muted" role="status">
            {words.line}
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
  if (surface === 'card') return <div className="px-3 pb-3">{row}</div>;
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
        icon={
          state ? (
            <PrStateIcon kind={prKind({ ...target, state })} size={14} checks={target.checks} />
          ) : (
            GitPullRequest
          )
        }
        onClick={() => {
          setOpen(!open);
        }}
      >
        #{number}
      </Button>
      {open && (
        <Suspense fallback={null}>
          <AutoFixPopover
            key={appSessionId + url}
            anchorRef={anchor}
            onClose={() => {
              setOpen(false);
            }}
            watch={watch}
            prUrl={url}
          >
            {row}
          </AutoFixPopover>
        </Suspense>
      )}
    </>
  );
}
