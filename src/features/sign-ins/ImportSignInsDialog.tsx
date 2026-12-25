import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, Globe, Search } from '@droidex/icons';

import { SiteIcon } from './SiteIcon';
import { Button } from '../../components/ui/Button';
import { Dialog, DialogActions, DialogBody, DialogTitle } from '../../components/ui/Dialog';
import { EmptyState } from '../../components/ui/EmptyState';
import { Input } from '../../components/ui/Field';
import { Row } from '../../components/ui/Row';
import { Select } from '../../components/ui/Select';
import { cn } from '../../components/ui/cn';
import type {
  SignInBrowser,
  SignInResult,
  SignInSite,
  SignInSource,
} from '../../lib/desktopContract';
import { browserSignIns, useSignInBrowsers } from '../../lib/signIns';
import { toast } from '../../lib/toast';
import { rememberSeen } from '../announcements/seenAnnouncements';

/** Rows drawn at once; search reaches the rest. */
const SHOWN = 80;

/**
 * Brings the sign-ins of chosen sites from another browser on this Mac. Nothing
 * is chosen for the user but the site they came here for, and nothing is read
 * from the other browser's encrypted cookies until they import.
 */
export function ImportSignInsDialog({
  site,
  onImported,
  onClose,
}: {
  /** The site a card is waiting on, chosen already when the browser has it. */
  site?: string;
  onImported?: (sites: string[]) => void;
  onClose: () => void;
}) {
  const browsers = useSignInBrowsers();
  const [picked, setPicked] = useState<string | null>(null);
  const [sites, setSites] = useState<SignInSite[] | null>(null);
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const [query, setQuery] = useState('');
  const [isImporting, setIsImporting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  const sources = useMemo(() => (browsers ?? []).flatMap(sourcesOf), [browsers]);
  const source = sources.find(({ value }) => value === picked) ?? sources.at(0);

  useEffect(() => {
    if (!source) return;
    let isCurrent = true;
    setSites(null);
    setChosen(new Set());
    setError(null);
    void askSignIns((signIns) => signIns.sites(source.from)).then((result) => {
      if (!isCurrent) return;
      if (!result.ok) {
        setError(result.error);
        setSites([]);
        return;
      }
      const wanted = site
        ? (result.value.find((entry) => entry.site === site) ??
          result.value.find((entry) => isOn(site, entry.site)))
        : undefined;
      setSites(
        wanted ? [wanted, ...result.value.filter((entry) => entry !== wanted)] : result.value,
      );
      if (wanted) setChosen(new Set([wanted.site]));
    });
    return () => {
      isCurrent = false;
    };
  }, [source, site]);

  const matches = (sites ?? []).filter((entry) => entry.site.includes(query.trim().toLowerCase()));
  const shown = matches.slice(0, SHOWN);
  const count = chosen.size;

  const toggle = (name: string) => {
    setChosen((current) => {
      const next = new Set(current);
      if (!next.delete(name)) next.add(name);
      return next;
    });
  };

  const start = async () => {
    if (!source || count === 0 || isImporting) return;
    setIsImporting(true);
    setError(null);
    const result = await askSignIns((signIns) =>
      signIns.importSites({ ...source.from, sites: [...chosen] }),
    );
    setIsImporting(false);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    const brought = result.value.sites;
    rememberSeen('sign-ins');
    toast.success(
      brought.length === count
        ? `Imported ${sitesCounted(count)}.`
        : `Imported ${String(brought.length)} of ${sitesCounted(count)}. The others did not change.`,
    );
    onImported?.(brought);
    onClose();
  };

  return (
    <Dialog
      size="form"
      onClose={onClose}
      dismissible={!isImporting}
      initialFocusRef={searchRef}
      aria-busy={isImporting}
    >
      <DialogTitle>Import your sign-ins</DialogTitle>
      <DialogBody className="flex min-h-0 flex-col gap-4">
        <p className="text-pretty text-body text-secondary">
          Pick the sites agents may use as you. DROIDEX’s browser will be signed in there, with no
          password needed.
        </p>

        {browsers?.length === 0 ? (
          <EmptyState
            icon={Globe}
            title="No browser to import from"
            description="This works with Chrome, Arc, Brave, Edge and Vivaldi on a Mac."
          />
        ) : (
          <>
            <div className="flex items-center gap-2">
              <Input
                ref={searchRef}
                className="min-w-0 flex-1"
                aria-label="Search sites"
                placeholder="Search sites"
                spellCheck={false}
                autoCorrect="off"
                autoCapitalize="off"
                value={query}
                disabled={isImporting}
                onChange={(event) => {
                  setQuery(event.target.value);
                }}
                leading={<Search className="mr-2 size-icon-sm text-muted" aria-hidden />}
              />
              <Select
                label="Browser"
                value={source?.value ?? ''}
                options={sources}
                placeholder="Looking…"
                disabled={isImporting || sources.length === 0}
                onChange={setPicked}
              />
            </div>
            <div
              role="group"
              aria-label="Sites"
              className="-mx-2 h-72 overflow-y-auto"
              inert={isImporting}
            >
              {sites === null ? (
                <LoadingSites />
              ) : (
                <>
                  {shown.map((entry) => (
                    <Row
                      key={entry.site}
                      role="checkbox"
                      aria-checked={chosen.has(entry.site)}
                      active={chosen.has(entry.site)}
                      icon={<SiteIcon site={entry.site} />}
                      label={entry.site}
                      meta={entry.signedIn ? undefined : 'Probably not signed in'}
                      trailing={<Tick on={chosen.has(entry.site)} />}
                      onClick={() => {
                        toggle(entry.site);
                      }}
                    />
                  ))}
                  {matches.length > shown.length && (
                    <p className="px-3 py-2 text-caption tabular-nums text-muted">
                      {matches.length - shown.length} more. Search to find one.
                    </p>
                  )}
                  {matches.length === 0 && !error && (
                    <p className="px-3 py-2 text-body text-muted">
                      {query ? `No site matches “${query}”.` : 'This profile has no sign-ins.'}
                    </p>
                  )}
                </>
              )}
            </div>
            {source && (
              <p className="text-pretty text-caption text-muted">
                Your Mac asks for its password next. Choose Allow, not Always Allow, so only this
                import can read {source.browser}’s sign-ins.
              </p>
            )}
          </>
        )}

        {error && (
          <p className="text-caption text-danger" role="alert">
            {error}
          </p>
        )}
      </DialogBody>
      <DialogActions>
        <Button variant="ghost" onClick={onClose} disabled={isImporting}>
          Cancel
        </Button>
        <Button
          variant="primary"
          loading={isImporting}
          busy={isImporting}
          disabled={count === 0}
          onClick={() => void start()}
        >
          {count === 0 ? 'Import' : `Import ${sitesCounted(count)}`}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

function LoadingSites() {
  return (
    <div role="status" aria-label="Loading sites" className="skeleton-delayed">
      {(['34%', '42%', '28%', '38%'] as const).map((width) => (
        <div key={width} className="flex h-control-md items-center gap-2 px-3">
          <div className="skeleton-block size-icon-md shrink-0 rounded-md" aria-hidden />
          <div className="skeleton-block h-3" style={{ width }} aria-hidden />
        </div>
      ))}
    </div>
  );
}

function Tick({ on }: { on: boolean }) {
  return (
    <Check className={cn('size-icon-sm shrink-0 text-primary', !on && 'invisible')} aria-hidden />
  );
}

interface Source {
  value: string;
  label: string;
  /** The browser's name. */
  browser: string;
  from: SignInSource;
}

// A browser with one profile goes by its own name.
function sourcesOf({ id, name, profiles }: SignInBrowser): Source[] {
  return profiles.map((profile) => ({
    value: `${id}/${profile.id}`,
    label: profiles.length === 1 ? name : `${name} · ${profile.name}`,
    browser: name,
    from: { browser: id, profile: profile.id },
  }));
}

type SignIns = NonNullable<ReturnType<typeof browserSignIns>>;

async function askSignIns<Value>(
  ask: (signIns: SignIns) => Promise<SignInResult<Value>>,
): Promise<SignInResult<Value>> {
  const signIns = browserSignIns();
  try {
    if (signIns) return await ask(signIns);
  } catch (error) {
    console.error('Reading sign-ins failed:', error);
  }
  return { ok: false, error: 'DROIDEX could not read the sign-ins. Try again.' };
}

const isOn = (host: string, site: string) => host === site || host.endsWith(`.${site}`);
const sitesCounted = (count: number) => (count === 1 ? '1 site' : `${String(count)} sites`);
