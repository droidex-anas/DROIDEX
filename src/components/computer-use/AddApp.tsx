import { useEffect, useRef, useState } from 'react';
import type { ComputerUseApp, ComputerUseInstalledEvent } from '@droidex/protocol';
import { Plus } from '@droidex/icons';
import { bridge } from '../../lib/bridge';
import { listInstalledApps } from '../../lib/commands';
import { searchItems } from '../../lib/searchMatch';
import { MacAppIcon } from '../MacAppIcon';
import { Button } from '../ui/Button';
import { Menu } from '../ui/Menu';
import { Picker, usePicker } from '../ui/Picker';
import { Popover } from '../ui/Popover';

type InstalledApp = ComputerUseInstalledEvent['apps'][number];

interface AddAppProps {
  /** The apps that have a row already. */
  listed: ComputerUseApp[];
  onAdd: (app: InstalledApp) => void;
}

/** Finds any app on this Mac and gives it a row of its own. */
export function AddApp({ listed, onAdd }: AddAppProps) {
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const close = () => {
    setOpen(false);
  };
  return (
    <>
      <Button
        ref={anchor}
        size="sm"
        variant="ghost"
        icon={Plus}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => {
          setOpen((was) => !was);
        }}
      >
        Add app
      </Button>
      <Popover
        open={open}
        onClose={close}
        anchorRef={anchor}
        label="Add app"
        placement="bottom-end"
        width={300}
      >
        <InstalledApps
          listed={listed}
          onAdd={(app) => {
            close();
            onAdd(app);
          }}
        />
      </Popover>
    </>
  );
}

function InstalledApps({ listed, onAdd }: AddAppProps) {
  const [installed, setInstalled] = useState<InstalledApp[] | null>(null);
  const [query, setQuery] = useState('');

  useEffect(() => {
    const unsubscribe = bridge.subscribe((event) => {
      if (event.type === 'computerUse.installed') setInstalled(event.apps);
    });
    listInstalledApps();
    return unsubscribe;
  }, []);

  const taken = new Set(listed.map(({ bundleId }) => bundleId.toLowerCase()));
  const addable = (installed ?? []).filter(({ bundleId }) => !taken.has(bundleId.toLowerCase()));
  const matches = searchItems(query, addable, ({ name }) => [name]);
  const picker = usePicker(
    matches.length,
    0,
    matches.map(({ bundleId }) => bundleId),
  );
  return (
    <Picker state={picker}>
      <Picker.Search
        value={query}
        onChange={(event) => {
          setQuery(event.target.value);
        }}
        placeholder="Search apps"
        aria-label="Search apps"
        busy={!installed}
      />
      <Picker.List label="Apps on this Mac" className="max-h-72">
        {matches.map((app, index) => (
          <Picker.Option
            key={app.bundleId}
            index={index}
            onSelect={() => {
              onAdd(app);
            }}
          >
            <MacAppIcon app={app} />
            <span className="min-w-0 flex-1 truncate">{app.name}</span>
          </Picker.Option>
        ))}
        {installed && matches.length === 0 && <Menu.Note>No apps match</Menu.Note>}
      </Picker.List>
    </Picker>
  );
}
