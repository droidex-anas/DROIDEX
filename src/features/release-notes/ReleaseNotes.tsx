import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ChevronRight, X } from '@droidex/icons';
import { AppUpdateButton } from '../../components/AppUpdateButton';
import { Markdown } from '../../components/Markdown';
import { Button } from '../../components/ui/Button';
import { cn } from '../../components/ui/cn';
import { Dialog, DialogTitle } from '../../components/ui/Dialog';
import { Select } from '../../components/ui/Select';
import { appUpdateLabel, useAppUpdate, type AppUpdate } from '../../lib/appUpdate';
import { setReleaseNotesOpen } from './releaseNotesOpen';
import { fetchReleaseNotes, RELEASES } from './releases';
import { markReleaseNotesRead } from './readVersion';
import { tellStory } from './story';

const close = () => {
  setReleaseNotesOpen(false);
};

/** What each version of DROIDEX brought, told from its biggest news to its smallest fix. */
export default function ReleaseNotes() {
  const update = useAppUpdate();
  const current = update?.current;

  // The one on its way opens first, as that is the one you have not seen.
  const incoming = update && update.status !== 'idle' ? update : null;
  const versions = [
    ...(incoming ? [incoming.version] : []),
    ...RELEASES.map(({ version }) => version),
  ];
  const [picked, setPicked] = useState<string | null>(null);
  // An even newer release can replace the picked one while this is open.
  const version = versions.find((each) => each === picked) ?? versions[0];
  useEffect(() => {
    if (current && version === current) markReleaseNotesRead(current);
  }, [current, version]);
  const release = RELEASES.find((each) => each.version === version);
  // The newest one comes before a version that is not in the app yet.
  const before = RELEASES.at(release ? RELEASES.indexOf(release) + 1 : 0);
  const scrollRef = useRef<HTMLDivElement>(null);
  const show = (next: string) => {
    setPicked(next);
    scrollRef.current?.scrollTo({ top: 0 });
    scrollRef.current?.focus({ preventScroll: true });
  };

  return (
    <Dialog size="full" onClose={close} initialFocusRef={scrollRef}>
      <div className="-m-6 flex min-h-0 flex-1 flex-col phone:m-0">
        <header className="flex flex-wrap items-center gap-2 py-3 pl-6 pr-3 phone:p-0">
          <DialogTitle className="mr-auto tabular-nums">What’s new in {version}</DialogTitle>
          {incoming?.version === version && <UpdateState update={incoming} />}
          <Select
            label="Version"
            value={version}
            options={versions.map((each) => ({
              value: each,
              label: each === current && each !== version ? `${each}, installed` : each,
            }))}
            onChange={show}
            className="w-28"
          />
          <Button variant="ghost" icon={X} aria-label="Close" onClick={close} />
        </header>
        <div
          ref={scrollRef}
          tabIndex={-1}
          data-testid="release-notes"
          className="min-h-0 flex-1 overflow-y-auto px-6 pb-12 outline-none phone:px-0"
        >
          {incoming?.version === version ? (
            <IncomingStory key={version} version={version} />
          ) : (
            release && <Story key={version} notes={release.notes} />
          )}
          {before && (
            <Spread
              className="pt-12"
              title={<h3 className="text-body-strong text-primary">Before this</h3>}
            >
              <div className="-mx-3 -my-2 flex">
                <button
                  type="button"
                  onClick={() => {
                    show(before.version);
                  }}
                  className="flex min-w-0 flex-1 select-none items-center gap-3 rounded-md px-3 py-2 text-left text-prose transition-colors hover:bg-elevated"
                >
                  <span className="shrink-0 tabular-nums text-primary">{before.version}</span>
                  <span className="min-w-0 flex-1 truncate text-muted">{before.headline}</span>
                  <ChevronRight aria-hidden="true" className="size-icon-sm shrink-0 text-muted" />
                </button>
              </div>
            </Spread>
          )}
        </div>
      </div>
    </Dialog>
  );
}

function UpdateState({ update }: { update: AppUpdate }) {
  if (!['downloading', 'preparing', 'restarting'].includes(update.status))
    return <AppUpdateButton update={update} />;
  return (
    <span role="status" className="px-2 text-body tabular-nums text-muted">
      {appUpdateLabel(update)}
      {update.status === 'downloading' && `, ${String(update.percent)}%`}
    </span>
  );
}

function Story({ notes }: { notes: string }) {
  const { chapters, sections } = tellStory(notes);
  return (
    <>
      {chapters.map(({ title, body }, index) => (
        <Spread
          key={index}
          className="pt-10"
          title={title && <h3 className="text-balance text-heading text-primary">{title}</h3>}
        >
          <Words>{body}</Words>
        </Spread>
      ))}
      {sections.map(({ heading, text }) => (
        <Spread
          key={heading}
          className="pt-12"
          title={<h3 className="text-body-strong text-primary">{heading}</h3>}
        >
          <Words>{text}</Words>
        </Spread>
      ))}
    </>
  );
}

/** What it is about on the left and the words on the right, one above the other on a phone. */
function Spread({
  title,
  className,
  children,
}: {
  title: ReactNode;
  className: string;
  children: ReactNode;
}) {
  return (
    <section className={cn('flex phone:flex-col phone:gap-2', className)}>
      <div className="w-2/5 shrink-0 pr-12 phone:w-full phone:pr-0">{title}</div>
      <div className="min-w-0 flex-1">{children}</div>
    </section>
  );
}

// The phrase that opens each point leads, in place of a bullet.
function Words({ children }: { children: string }) {
  return (
    <div className="text-secondary [&_li]:pl-0 [&_li]:text-secondary [&_p]:text-secondary [&_strong]:font-medium [&_ul]:list-none [&_ul]:space-y-3 [&_ul]:pl-0">
      <Markdown allowGeneratedContent={false} allowImages={false}>
        {children}
      </Markdown>
    </div>
  );
}

type Incoming = { status: 'loading' | 'failed' } | { status: 'loaded'; notes: string };

function IncomingStory({ version }: { version: string }) {
  const [incoming, setIncoming] = useState<Incoming>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const request = new AbortController();
    setIncoming({ status: 'loading' });
    fetchReleaseNotes(version, request.signal).then(
      (notes) => {
        if (!request.signal.aborted) setIncoming({ status: 'loaded', notes });
      },
      () => {
        if (!request.signal.aborted) setIncoming({ status: 'failed' });
      },
    );
    return () => {
      request.abort();
    };
  }, [version, attempt]);

  if (incoming.status === 'loaded') return <Story notes={incoming.notes} />;
  if (incoming.status === 'failed')
    return (
      <div className="flex flex-wrap items-center justify-between gap-4 pt-8">
        <p className="text-prose text-secondary">
          These notes couldn’t be loaded. Check your internet connection.
        </p>
        <Button
          onClick={() => {
            setAttempt((count) => count + 1);
          }}
        >
          Load again
        </Button>
      </div>
    );
  return (
    <div role="status" aria-label="Loading release notes" className="skeleton-delayed">
      {['w-2/3', 'w-1/2', 'w-3/4'].map((width) => (
        <Spread
          key={width}
          className="pt-8"
          title={<div className={cn('skeleton-block h-4', width)} />}
        >
          <div className="skeleton-block mb-3 h-3 w-full" />
          <div className="skeleton-block mb-3 h-3 w-11/12" />
          <div className="skeleton-block h-3 w-2/3" />
        </Spread>
      ))}
    </div>
  );
}
