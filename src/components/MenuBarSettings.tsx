import { useState } from 'react';
import type { MenuBarApi, MenuBarPreference } from '../lib/desktopContract';
import { useMenuBarPreference } from '../hooks/useMenuBarPreference';
import { menuBarApi } from '../lib/menuBar';
import { useBotStatus } from './bots/botStatus';
import { SettingRow } from './settingsKit';
import { Switch } from './Switch';
import { Card } from './ui/Card';
import { SectionHeader } from './ui/SectionHeader';
import { SegmentedControl } from './ui/SegmentedControl';

export function MenuBarSettings() {
  const api = menuBarApi();
  return api ? <MenuBarSettingsCard api={api} /> : null;
}

function MenuBarSettingsCard({ api }: { api: MenuBarApi }) {
  const [preference, change] = useMenuBarPreference(api);
  const { name } = useBotStatus();
  const [error, setError] = useState('');
  const isBotOff = !preference?.bot;

  const save = (patch: Partial<MenuBarPreference>) => {
    setError('');
    change(patch).catch(() => {
      setError('Could not save the menu bar preference. Try again.');
    });
  };

  return (
    <>
      <SectionHeader title="Menu bar" />
      <Card className="mb-8">
        <SettingRow
          label="DROIDEX in the menu bar"
          description="Recent chats and a new chat, one click away."
          switchControl
        >
          <Switch
            label="DROIDEX in the menu bar"
            checked={preference?.app ?? false}
            disabled={!preference}
            onChange={(app) => {
              save({ app });
            }}
          />
        </SettingRow>
        <SettingRow
          label="Bot in the menu bar"
          description={`${name}’s chat drops down from its own icon.`}
          switchControl
        >
          <Switch
            label="Bot in the menu bar"
            checked={preference?.bot ?? false}
            disabled={!preference}
            onChange={(bot) => {
              save({ bot });
            }}
          />
        </SettingRow>
        <SettingRow
          label="Bot chat size"
          description="Drag the bottom edge of the chat to change it there."
        >
          <SegmentedControl
            label="Bot chat size"
            options={[
              { value: 'compact', label: 'Compact' },
              { value: 'expanded', label: 'Expanded' },
            ]}
            value={preference?.botSize ?? ''}
            disabled={isBotOff}
            onChange={(botSize) => {
              save({ botSize });
            }}
          />
        </SettingRow>
        <SettingRow
          label="Drop down new messages"
          description="Off uses a macOS notification instead, which Focus can silence."
          switchControl
        >
          <Switch
            label="Drop down new messages"
            checked={preference?.botDropsDown ?? false}
            disabled={isBotOff}
            onChange={(botDropsDown) => {
              save({ botDropsDown });
            }}
          />
        </SettingRow>
        {error && (
          <p role="alert" className="px-4 py-3 text-body text-danger">
            {error}
          </p>
        )}
      </Card>
    </>
  );
}
