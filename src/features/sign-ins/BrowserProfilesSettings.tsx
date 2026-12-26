import { useCallback, useEffect, useRef, useState } from 'react';
import { AnimatePresence } from 'framer-motion';
import { CircleUser, Ellipsis } from '@droidex/icons';
import { SettingRow } from '../../components/settingsKit';
import { useVaultAction } from '../../components/secrets/useVaultAction';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { Dialog, DialogActions, DialogBody, DialogTitle } from '../../components/ui/Dialog';
import { Menu } from '../../components/ui/Menu';
import { SectionHeader } from '../../components/ui/SectionHeader';
import {
  refreshBrowserProfiles,
  removeBrowserProfile,
  useBrowserProfiles,
} from '../../lib/browserProfiles';
import type { BrowserProfile } from '../../lib/desktopContract';
import { browserSignIns, useSignInBrowsers } from '../../lib/signIns';
import { ImportSignInsDialog } from './ImportSignInsDialog';
import { ProfileNameDialog } from './ProfileNameDialog';
import { SiteIcon } from './SiteIcon';
import { sitesCounted } from './sitesCounted';

/** Sites listed before "Show all". */
const FIRST_SITES = 5;

/** Settings › Passwords & keys: the browser's profiles and what each is signed in to. */
export function BrowserProfilesSettings() {
  const all = useBrowserProfiles();
  const [isNewOpen, setIsNewOpen] = useState(false);
  // Counts the imports, so every profile's sites are read again after one.
  const [imports, setImports] = useState(0);
  const [importInto, setImportInto] = useState<string | null>(null);
  const canImport = Boolean(useSignInBrowsers()?.length);
  if (!all) return null;

  return (
    <section className="mt-10">
      <SectionHeader
        title="Browser profiles"
        description="Each keeps its own sign-ins, such as work apart from personal. Switch a chat’s profile in its browser’s toolbar. Agents there can use its sites as you."
        action={
          <Button
            size="sm"
            onClick={() => {
              setIsNewOpen(true);
            }}
          >
            New profile
          </Button>
        }
      />
      <div className="flex flex-col gap-3">
        {all.profiles.map((profile) => (
          <ProfileCard
            key={`${profile.id} ${String(imports)}`}
            profile={profile}
            isFirst={profile.id === all.firstId}
            firstName={all.profiles.find(({ id }) => id === all.firstId)?.name ?? ''}
            onImport={
              canImport
                ? () => {
                    setImportInto(profile.id);
                  }
                : undefined
            }
          />
        ))}
      </div>
      <AnimatePresence>
        {isNewOpen && (
          <ProfileNameDialog
            onSave={async (name) => {
              const made = await browserSignIns()?.createProfile({ name });
              await refreshBrowserProfiles();
              return made;
            }}
            onClose={() => {
              setIsNewOpen(false);
            }}
          />
        )}
        {importInto !== null && (
          <ImportSignInsDialog
            into={importInto}
            onImported={() => {
              setImports((count) => count + 1);
            }}
            onClose={() => {
              setImportInto(null);
            }}
          />
        )}
      </AnimatePresence>
    </section>
  );
}

function ProfileCard({
  profile,
  isFirst,
  firstName,
  onImport,
}: {
  profile: BrowserProfile;
  isFirst: boolean;
  /** Where the chats of a deleted profile go. */
  firstName: string;
  onImport?: () => void;
}) {
  const { id, name } = profile;
  const [sites, setSites] = useState<string[] | null>(null);
  const [showsAll, setShowsAll] = useState(false);
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const [dialog, setDialog] = useState<'rename' | 'delete' | null>(null);
  const moreRef = useRef<HTMLButtonElement>(null);
  const { busy, error, setError, run } = useVaultAction<string>();

  const refresh = useCallback(async () => {
    const result = await browserSignIns()?.signedIn({ profile: id });
    if (result?.ok) setSites(result.value);
    else setError(result?.error ?? null);
  }, [id, setError]);

  useEffect(() => {
    refresh().catch(() => {
      setError('Its sites could not be read. Restart DROIDEX and try again.');
    });
  }, [refresh, setError]);

  const signOut = async (site: string) => {
    await run(site, async () => browserSignIns()?.forget({ profile: id, site }) ?? { ok: true });
    await refresh();
  };
  const shown = showsAll ? (sites ?? []) : (sites ?? []).slice(0, FIRST_SITES);

  return (
    <Card as="article" aria-label={name}>
      <SettingRow
        icon={<CircleUser className="size-icon-md shrink-0 text-secondary" aria-hidden />}
        label={<span className="text-body-strong">{name}</span>}
        description={sites && describe(sites.length)}
      >
        <div className="flex items-center gap-1">
          {onImport && (
            <Button size="sm" onClick={onImport}>
              Import sign-ins
            </Button>
          )}
          <Button
            ref={moreRef}
            variant="ghost"
            size="sm"
            icon={Ellipsis}
            aria-label={`More for ${name}`}
            aria-expanded={isMenuOpen}
            onClick={() => {
              setIsMenuOpen((current) => !current);
            }}
          />
        </div>
        <Menu
          open={isMenuOpen}
          onClose={() => {
            setIsMenuOpen(false);
          }}
          anchorRef={moreRef}
          label={name}
        >
          <Menu.Item
            onSelect={() => {
              setDialog('rename');
            }}
          >
            Rename…
          </Menu.Item>
          {!isFirst && (
            <Menu.Item
              danger
              onSelect={() => {
                setDialog('delete');
              }}
            >
              Delete…
            </Menu.Item>
          )}
        </Menu>
      </SettingRow>
      {shown.map((site) => (
        <SettingRow key={site} icon={<SiteIcon site={site} />} label={site}>
          <Button
            variant="ghost"
            size="sm"
            loading={busy === site}
            disabled={busy !== null && busy !== site}
            aria-label={`Sign out of ${site}`}
            onClick={() => void signOut(site)}
          >
            Sign out
          </Button>
        </SettingRow>
      ))}
      {sites && sites.length > shown.length && (
        <div className="px-2 pb-2">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              setShowsAll(true);
            }}
          >
            Show all {sites.length}
          </Button>
        </div>
      )}
      {error && (
        <p className="px-4 pb-3 text-caption text-danger" role="alert">
          {error}
        </p>
      )}
      <AnimatePresence>
        {dialog === 'rename' && (
          <ProfileNameDialog
            current={name}
            onSave={async (next) => {
              const renamed = await browserSignIns()?.renameProfile({ id, name: next });
              await refreshBrowserProfiles();
              return renamed;
            }}
            onClose={() => {
              setDialog(null);
            }}
          />
        )}
        {dialog === 'delete' && (
          <DeleteProfileDialog
            name={name}
            firstName={firstName}
            onDelete={() => removeBrowserProfile(id)}
            onClose={() => {
              setDialog(null);
            }}
          />
        )}
      </AnimatePresence>
    </Card>
  );
}

function DeleteProfileDialog({
  name,
  firstName,
  onDelete,
  onClose,
}: {
  name: string;
  firstName: string;
  onDelete: () => ReturnType<typeof removeBrowserProfile>;
  onClose: () => void;
}) {
  const { busy, error, run } = useVaultAction();
  const isBusy = busy !== null;
  return (
    <Dialog role="alertdialog" onClose={onClose} dismissible={!isBusy}>
      <DialogTitle>Delete {name}?</DialogTitle>
      <DialogBody>
        <p className="text-pretty text-body text-secondary">
          DROIDEX signs out of its sites and removes what they kept here. Chats that use it go to{' '}
          {firstName}. Your other browsers stay as they are.
        </p>
        {error && (
          <p className="text-caption text-danger" role="alert">
            {error}
          </p>
        )}
      </DialogBody>
      <DialogActions>
        <Button variant="ghost" onClick={onClose} disabled={isBusy}>
          Cancel
        </Button>
        <Button
          variant="danger"
          loading={isBusy}
          busy={isBusy}
          onClick={() => {
            void run('save', onDelete).then((isDone) => {
              if (isDone) onClose();
            });
          }}
        >
          Delete profile
        </Button>
      </DialogActions>
    </Dialog>
  );
}

const describe = (count: number) =>
  count === 0 ? 'Not signed in anywhere yet' : `Signed in to ${sitesCounted(count)}`;
