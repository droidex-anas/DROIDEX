import { useEffect, useRef, useState, type ReactNode } from 'react';
import type {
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
  setOtherAppsLevel,
} from '../../lib/commands';
import { LEVELS, levelLabel, MEANING } from '../../lib/computerUseLevels';
import { MacAppIcon } from '../MacAppIcon';
import { SettingRow } from '../settingsKit';
import { Button } from '../ui/Button';
import { Card } from '../ui/Card';
import { Menu } from '../ui/Menu';
import { SectionHeader } from '../ui/SectionHeader';
import { Select } from '../ui/Select';
import { CursorLook } from './CursorLook';

type OpenApp = ComputerUseAppsEvent['running'][number];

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
          <SectionHeader title="Waiting for your answer" />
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
          description="What agents may do in each app on their own. Anything more waits for your OK in the chat, unless you say there that they can always use the app."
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
            <LevelRow
              key={app.bundleId}
              icon={<MacAppIcon app={app} size={32} />}
              name={app.name}
              level={app.level}
              onChange={(level) => {
                setComputerUseLevel({ ...app, level });
              }}
            />
          ))}
          <LevelRow
            icon={<AppWindow size={32} className="shrink-0 text-muted" aria-hidden />}
            name="Every other app"
            level={listing.others}
            onChange={setOtherAppsLevel}
          />
        </Card>
      </section>
      <CursorLook value={listing.cursor} />
    </div>
  );
}

function ProposalRow({ proposal }: { proposal: ComputerUseProposal }) {
  const { agent, reason, ...app } = proposal;
  return (
    <SettingRow
      icon={<MacAppIcon app={app} size={32} />}
      label={app.name}
      description={`${agent} asked for ${levelLabel(app.level)}${reason ? `: ${reason}` : ''}`}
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

function LevelRow({
  icon,
  name,
  level,
  onChange,
}: {
  icon: ReactNode;
  name: string;
  level: ComputerUseLevel;
  onChange: (level: ComputerUseLevel) => void;
}) {
  return (
    <SettingRow icon={icon} label={name} description={MEANING[level]}>
      <Select
        label={`What agents may do in ${name}`}
        className="w-36"
        options={LEVELS}
        value={level}
        onChange={onChange}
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
