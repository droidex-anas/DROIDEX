import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  ComputerUseApp,
  ComputerUseAppsEvent,
  ComputerUseLevel,
  ComputerUseProposal,
} from '@droidex/protocol';
import { AppWindow, Plus } from '@droidex/icons';
import { bridge } from '../../lib/bridge';
import {
  dismissComputerUseProposal,
  listComputerUseApps,
  setComputerUseLevel,
} from '../../lib/commands';
import { macAppIcon } from '../../lib/desktop';
import { AppIcon } from '../AppIcon';
import { SettingRow } from '../settingsKit';
import { Button } from '../ui/Button';
import { Card } from '../ui/Card';
import { Menu } from '../ui/Menu';
import { SectionHeader } from '../ui/SectionHeader';
import { SegmentedControl, type Segment } from '../ui/SegmentedControl';

type OpenApp = ComputerUseAppsEvent['running'][number];

const LEVELS: readonly Segment<ComputerUseLevel>[] = [
  { value: 'ask', label: 'Ask first' },
  { value: 'read', label: 'Read only' },
  { value: 'click', label: 'Click' },
  { value: 'full', label: 'Full' },
];

const MEANING: Record<ComputerUseLevel, string> = {
  ask: 'Agents ask you before each step',
  read: 'Agents can read it and take screenshots',
  click: 'Agents can read, click and scroll',
  full: 'Agents can read, click and type',
};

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
    <div className="animate-fade">
      {listing.proposed.length > 0 && (
        <section className="mt-8">
          <SectionHeader title="Suggested by agents" />
          <Card>
            {listing.proposed.map((proposal) => (
              <ProposalRow key={proposal.bundleId} proposal={proposal} />
            ))}
          </Card>
        </section>
      )}
      <section className="mt-8">
        <SectionHeader
          title="Apps"
          description="What agents may do in each app on their own. Anything more waits for your OK in the chat."
          action={
            <AddApp
              apps={listing.running}
              onAdd={(app) => {
                setComputerUseLevel({ ...app, level: 'read' });
              }}
            />
          }
        />
        <Card>
          {listing.apps.map((app) => (
            <AppRow key={app.bundleId} app={app} />
          ))}
        </Card>
      </section>
    </div>
  );
}

function ProposalRow({ proposal }: { proposal: ComputerUseProposal }) {
  const { agent, reason, ...app } = proposal;
  const level = LEVELS.find(({ value }) => value === app.level)?.label ?? app.level;
  return (
    <SettingRow
      icon={<MacAppIcon app={app} size={32} />}
      label={app.name}
      description={`${agent} suggests ${level}${reason ? `: ${reason}` : ''}`}
    >
      <div className="flex shrink-0 gap-2">
        <Button
          size="sm"
          variant="ghost"
          onClick={() => {
            dismissComputerUseProposal(app.bundleId);
          }}
        >
          Dismiss
        </Button>
        <Button
          size="sm"
          onClick={() => {
            setComputerUseLevel(app);
          }}
        >
          Allow
        </Button>
      </div>
    </SettingRow>
  );
}

function AppRow({ app }: { app: ComputerUseApp }) {
  return (
    <SettingRow
      icon={<MacAppIcon app={app} size={32} />}
      label={app.name}
      description={MEANING[app.level]}
    >
      <SegmentedControl
        label={`What agents may do in ${app.name}`}
        size="md"
        className="shrink-0"
        options={LEVELS}
        value={app.level}
        onChange={(level) => {
          setComputerUseLevel({ ...app, level });
        }}
      />
    </SettingRow>
  );
}

/** Offers the apps that are open now and not in the list yet. */
function AddApp({ apps, onAdd }: { apps: OpenApp[]; onAdd: (app: OpenApp) => void }) {
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  if (apps.length === 0) return null;
  return (
    <>
      <Button
        ref={anchor}
        size="sm"
        variant="ghost"
        icon={Plus}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => {
          setOpen((was) => !was);
        }}
      >
        Add app
      </Button>
      <Menu
        open={open}
        onClose={() => {
          setOpen(false);
        }}
        anchorRef={anchor}
        label="Open apps"
        placement="bottom-end"
      >
        {apps.map((app) => (
          <Menu.Item
            key={app.bundleId}
            onSelect={() => {
              onAdd(app);
            }}
          >
            <MacAppIcon app={app} />
            <span className="flex-1 truncate">{app.name}</span>
          </Menu.Item>
        ))}
      </Menu>
    </>
  );
}

function MacAppIcon({ app: { bundleId, name }, size }: { app: OpenApp; size?: number }) {
  const read = useCallback(() => macAppIcon({ bundleId, name }), [bundleId, name]);
  return <AppIcon id={bundleId} read={read} fallback={AppWindow} size={size} />;
}
