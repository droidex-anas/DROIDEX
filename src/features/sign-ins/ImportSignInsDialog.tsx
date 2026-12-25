import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Globe } from '@droidex/icons';

import { SitePicker } from './SitePicker';
import { MacAppIcon } from '../../components/MacAppIcon';
import { Button } from '../../components/ui/Button';
import { Dialog, DialogActions, DialogBody, DialogTitle } from '../../components/ui/Dialog';
import { EmptyState } from '../../components/ui/EmptyState';
import { Select } from '../../components/ui/Select';
import type {
  SignInBrowser,
  SignInResult,
  SignInSite,
  SignInSource,
} from '../../lib/desktopContract';
import { browserSignIns, isOnSite, useSignInBrowsers } from '../../lib/signIns';
import { toast } from '../../lib/toast';
import { rememberSeen } from '../announcements/seenAnnouncements';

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
          result.value.find((entry) => isOnSite(site, entry.site)))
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

  const isUnreadable = error !== null && sites?.length === 0;
  const count = chosen.size;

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
          Agents can use the sites you pick as you, without signing in again.
        </p>

        {browsers?.length === 0 ? (
          <EmptyState
            icon={Globe}
            title="No browser to import from"
            description="This works with Chrome, Arc, Brave, Edge and Vivaldi on a Mac."
          />
        ) : (
          <>
            <Select
              label="Import from"
              className="w-full"
              value={source?.value ?? ''}
              options={sources}
              placeholder="Looking…"
              disabled={isImporting || sources.length === 0}
              onChange={setPicked}
            />
            {!isUnreadable && (
              <SitePicker
                sites={sites}
                chosen={chosen}
                onChange={setChosen}
                disabled={isImporting}
                searchRef={searchRef}
              />
            )}
            {source && !isUnreadable && (
              <p className="text-pretty text-caption text-muted" aria-live="polite">
                {isImporting
                  ? `Waiting for your Mac. Enter its password in the prompt from “security”, then choose Allow.`
                  : `Next, your Mac asks for its password to unlock ${source.browser}’s sign-ins, in a prompt from “security”. Choose Allow, not Always Allow. The import stays on this Mac.`}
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

interface Source {
  value: string;
  label: string;
  icon: ReactNode;
  /** The browser's name. */
  browser: string;
  from: SignInSource;
}

// A browser with one profile goes by its own name.
function sourcesOf({ id, name, app, profiles }: SignInBrowser): Source[] {
  return profiles.map((profile) => ({
    value: `${id}/${profile.id}`,
    label: profiles.length === 1 ? name : `${name} · ${profile.name}`,
    icon: <MacAppIcon app={{ name: app }} />,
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

const sitesCounted = (count: number) => (count === 1 ? '1 site' : `${String(count)} sites`);
