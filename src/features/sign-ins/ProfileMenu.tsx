import { useCallback, useRef, useState } from 'react';
import { AnimatePresence } from 'framer-motion';
import { CircleUser, Download, Plus, Settings } from '@droidex/icons';
import { useCloseForPage } from '../../components/browser/useCloseForPage';
import { Button } from '../../components/ui/Button';
import { Menu } from '../../components/ui/Menu';
import { Tooltip } from '../../components/ui/Tooltip';
import { useStoreDispatch } from '../../hooks/useStore';
import { profileOfPage, switchPageProfile, useBrowserProfiles } from '../../lib/browserProfiles';
import { browserSignIns, useSignInBrowsers } from '../../lib/signIns';
import { toast } from '../../lib/toast';
import { ImportSignInsDialog } from './ImportSignInsDialog';
import { ProfileNameDialog } from './ProfileNameDialog';

/** Which profile a chat's page is on, and the way to another one or to more sign-ins. */
export function ProfileMenu({
  browserSessionId,
  onReload,
}: {
  /** Undefined until the chat has a page; the next one opens with what is picked. */
  browserSessionId: string | undefined;
  /** The page's sign-ins changed under it. */
  onReload: () => void;
}) {
  const dispatch = useStoreDispatch();
  const all = useBrowserProfiles();
  const browsers = useSignInBrowsers();
  const [isOpen, setIsOpen] = useState(false);
  const [dialog, setDialog] = useState<'import' | 'new' | null>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const close = useCallback(() => {
    setIsOpen(false);
  }, []);
  useCloseForPage(isOpen, close, menuRef, buttonRef);
  if (!all) return null;

  const id = profileOfPage(all, browserSessionId);
  const name = all.profiles.find((profile) => profile.id === id)?.name ?? '';
  const isOnlyOne = all.profiles.length === 1;

  const switchTo = async (next: string) => {
    if (next === id) return;
    const result = await switchPageProfile(browserSessionId, next);
    if (result && !result.ok) toast.error(result.error);
  };

  return (
    <>
      <Tooltip label={`Browser profile: ${name}`} placement="bottom">
        <Button
          ref={buttonRef}
          variant="ghost"
          size="sm"
          icon={CircleUser}
          aria-label={`Browser profile: ${name}`}
          aria-haspopup="menu"
          aria-expanded={isOpen}
          labelClassName="max-w-24"
          onClick={() => {
            setIsOpen((current) => !current);
          }}
        >
          {/* With one profile there is nothing to tell apart. */}
          {isOnlyOne ? undefined : name}
        </Button>
      </Tooltip>
      <Menu
        ref={menuRef}
        open={isOpen}
        onClose={close}
        anchorRef={buttonRef}
        label="Browser profile"
        placement="bottom-end"
      >
        {all.profiles.map((profile) => (
          <Menu.Item
            key={profile.id}
            icon={CircleUser}
            checked={profile.id === id}
            onSelect={() => void switchTo(profile.id)}
          >
            <Menu.Text>{profile.name}</Menu.Text>
          </Menu.Item>
        ))}
        <Menu.Item
          icon={Plus}
          onSelect={() => {
            setDialog('new');
          }}
        >
          New profile…
        </Menu.Item>
        <Menu.Divider />
        {browsers !== null && browsers.length > 0 && (
          <Menu.Item
            icon={Download}
            onSelect={() => {
              setDialog('import');
            }}
          >
            Import sign-ins…
          </Menu.Item>
        )}
        <Menu.Item
          icon={Settings}
          onSelect={() => {
            dispatch({ type: 'OPEN_SETTINGS', request: { tab: 'Passwords & keys' } });
          }}
        >
          Manage profiles
        </Menu.Item>
      </Menu>
      <AnimatePresence>
        {dialog === 'new' && (
          <ProfileNameDialog
            onSave={async (chosen) => {
              const made = await browserSignIns()?.createProfile({ name: chosen });
              return made?.ok ? switchPageProfile(browserSessionId, made.value.id) : made;
            }}
            onClose={() => {
              setDialog(null);
            }}
          />
        )}
        {dialog === 'import' && (
          <ImportSignInsDialog
            into={id}
            onImported={({ into }) => {
              if (into === id) onReload();
              else void switchTo(into);
            }}
            onClose={() => {
              setDialog(null);
            }}
          />
        )}
      </AnimatePresence>
    </>
  );
}
