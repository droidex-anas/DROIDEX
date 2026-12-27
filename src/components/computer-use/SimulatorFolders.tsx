import { useEffect, useState } from 'react';
import { Folder } from '@droidex/icons';
import { bridge } from '../../lib/bridge';
import { listSimulatorFolders, removeSimulatorFolder } from '../../lib/commands';
import { simulatorApi } from '../../lib/simulator';
import { SettingRow } from '../settingsKit';
import { Button } from '../ui/Button';
import { Card } from '../ui/Card';
import { SectionHeader } from '../ui/SectionHeader';

/** The projects whose iOS apps agents may build and use without asking. The sidecar keeps them. */
export function SimulatorFolders() {
  const [folders, setFolders] = useState<string[]>([]);
  const [isSupported, setSupported] = useState(false);

  useEffect(() => {
    let isCurrent = true;
    const unsubscribe = bridge.subscribe((event) => {
      if (event.type === 'simulator.folders') setFolders(event.folders);
    });
    listSimulatorFolders();
    simulatorApi()
      ?.support()
      .then(
        ({ ok }) => {
          if (isCurrent) setSupported(ok);
        },
        (error: unknown) => {
          console.error('Could not tell whether this Mac can show simulators.', error);
        },
      );
    return () => {
      isCurrent = false;
      unsubscribe();
    };
  }, []);

  // A project allowed once stays removable, whatever has become of Xcode since.
  if (!isSupported && folders.length === 0) return null;
  return (
    <section className="mt-8 animate-fade">
      <SectionHeader
        title="iOS apps"
        description="Projects whose apps agents may build and use in the simulator without asking. Building runs the project’s own scripts on this Mac."
      />
      <Card>
        {folders.length === 0 && (
          <SettingRow
            label="No projects yet"
            description="A project is listed here once you let agents build its app from a chat."
          />
        )}
        {folders.map((folder) => (
          <SettingRow
            key={folder}
            icon={<Folder aria-hidden className="size-icon-md shrink-0 text-muted" />}
            label={folder.split('/').findLast(Boolean) ?? folder}
            description={<span className="[overflow-wrap:anywhere]">{folder}</span>}
          >
            <Button
              variant="ghost"
              size="sm"
              aria-label={`Remove ${folder}`}
              onClick={() => {
                removeSimulatorFolder(folder);
              }}
            >
              Remove
            </Button>
          </SettingRow>
        ))}
      </Card>
    </section>
  );
}
