import { useEffect, useState } from 'react';
import type { ComputerUseAppsEvent, ComputerUseLevel } from '@droidex/protocol';
import { bridge } from '../../lib/bridge';
import { listComputerUseApps, setComputerUseLevel } from '../../lib/commands';
import { SettingRow } from '../settingsKit';
import { Card } from '../ui/Card';
import { SectionHeader } from '../ui/SectionHeader';
import { Select, type SelectOption } from '../ui/Select';

const LEVELS: readonly SelectOption<ComputerUseLevel>[] = [
  { value: 'ask', label: 'Ask first' },
  { value: 'read', label: 'Read only' },
  { value: 'click', label: 'Click' },
  { value: 'full', label: 'Full' },
];

/** What agents may do in each app without asking. The sidecar keeps and enforces it. */
export function AppLevels() {
  const [listing, setListing] = useState<ComputerUseAppsEvent | null>(null);

  useEffect(() => {
    const unsubscribe = bridge.subscribe((event) => {
      if (event.type === 'computerUse.apps') setListing(event);
    });
    listComputerUseApps();
    window.addEventListener('focus', listComputerUseApps);
    return () => {
      unsubscribe();
      window.removeEventListener('focus', listComputerUseApps);
    };
  }, []);

  if (!listing) return null;
  return (
    <section className="mt-10">
      <SectionHeader
        title="Apps"
        description="What agents may do in each app without asking you. Read only covers reading and screenshots, Click adds clicking and scrolling, and Full adds typing and keys. Anything more needs your OK in the chat."
      />
      <Card>
        {listing.apps.map((app) => (
          <SettingRow key={app.bundleId} label={app.name}>
            <Select
              label={`Level for ${app.name}`}
              value={app.level}
              className="w-36"
              options={LEVELS}
              onChange={(level) => {
                setComputerUseLevel({ ...app, level });
              }}
            />
          </SettingRow>
        ))}
        {listing.running.length > 0 && (
          <SettingRow label="Another app" description="Any app that is open now.">
            <Select
              label="Add an app"
              value=""
              placeholder="Add app…"
              className="w-36"
              options={listing.running.map(({ bundleId, name }) => ({
                value: bundleId,
                label: name,
              }))}
              onChange={(bundleId) => {
                const app = listing.running.find((open) => open.bundleId === bundleId);
                if (app) setComputerUseLevel({ ...app, level: 'read' });
              }}
            />
          </SettingRow>
        )}
      </Card>
    </section>
  );
}
