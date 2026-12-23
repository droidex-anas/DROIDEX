import { useState } from 'react';
import { notify } from '../lib/desktop';
import type { NotifyResult } from '../lib/desktopContract';
import {
  requestNotificationPermission,
  type NotificationPermissionResult,
} from '../lib/notificationPermission';
import {
  FINISH_NOTIFICATION_TEST_ACTION,
  FINISH_NOTIFICATION_TOGGLES,
} from '../lib/finishNotificationControls';
import {
  loadFinishNotificationSettings,
  saveFinishNotificationSettings,
  type FinishNotificationSettings,
} from '../lib/finishNotifications';
import { toast } from '../lib/toast';
import { Switch } from './Switch';
import { Button } from './ui/Button';
import { PageHeader } from './ui/Page';
import { Card } from './ui/Card';
import { SettingRow } from './settingsKit';
import { SectionHeader } from './ui/SectionHeader';

// Settings → Notifications. Desktop turn-finished banners.

type SettingKey = keyof FinishNotificationSettings;

function rowMatches(label: string, description: string, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return false;
  return `${label} ${description}`.toLowerCase().includes(q);
}

function notificationFailureMessage(result: Exclude<NotifyResult, { shown: true }>): string {
  if (result.reason === 'permission_denied') {
    return 'Notifications are disabled for DROIDEX. Enable them in macOS System Settings.';
  }
  if (result.reason === 'unsupported') {
    return 'Desktop notifications are unavailable in this DROIDEX environment.';
  }
  if (result.reason === 'timeout') {
    return 'DROIDEX could not confirm the notification. Check macOS notification settings.';
  }
  return result.message ?? 'macOS could not show the notification. Check notification settings.';
}

function notificationPermissionFailureMessage(
  permission: Exclude<NotificationPermissionResult, 'granted'>,
): string {
  if (permission === 'denied') {
    return 'Notifications are disabled for DROIDEX. Enable them in macOS System Settings.';
  }
  if (permission === 'default') {
    return 'Notification permission was not granted. Try again when you are ready.';
  }
  return 'Desktop notifications are unavailable in this DROIDEX environment.';
}

export function NotificationsSettings({ highlightQuery = '' }: { highlightQuery?: string }) {
  const [settings, setSettings] = useState<FinishNotificationSettings>(() =>
    loadFinishNotificationSettings(),
  );
  const [testing, setTesting] = useState(false);

  const update = (key: SettingKey, value: boolean) => {
    setSettings((prev) => saveFinishNotificationSettings({ ...prev, [key]: value }));
  };

  const enableNotifications = async () => {
    const permission = await requestNotificationPermission();
    if (permission !== 'granted') {
      toast.error(notificationPermissionFailureMessage(permission));
      return;
    }
    update('enabled', true);
  };

  const sendTest = async () => {
    setTesting(true);
    try {
      const permission = await requestNotificationPermission();
      if (permission !== 'granted') {
        toast.error(notificationPermissionFailureMessage(permission));
        return;
      }
      const result = await notify(
        'DROIDEX',
        'Test notification — turn finished snippet looks like this.',
        {
          silent: !settings.playSound,
        },
      );
      if (result.shown) {
        toast.info('Test notification shown.');
      } else {
        toast.error(notificationFailureMessage(result));
      }
    } catch {
      toast.error(
        'Could not show a notification. Check system notification permissions for Electron/DROIDEX.',
      );
    } finally {
      setTesting(false);
    }
  };

  const testHighlighted = rowMatches(
    FINISH_NOTIFICATION_TEST_ACTION.label,
    FINISH_NOTIFICATION_TEST_ACTION.description,
    highlightQuery,
  );

  return (
    <div>
      <PageHeader
        title="Notifications"
        description="Desktop banners when a model turn finishes. Click a banner to jump back to that chat."
      />

      <SectionHeader title="Finish alerts" />
      <Card className="mb-6">
        {FINISH_NOTIFICATION_TOGGLES.map(({ key, label, description, needsMaster }) => {
          const highlighted = rowMatches(label, description, highlightQuery);
          return (
            <SettingRow key={key} label={label} description={description} highlighted={highlighted}>
              <Switch
                label={label}
                checked={settings[key]}
                disabled={needsMaster && !settings.enabled}
                onChange={(value) => {
                  if (key === 'enabled' && value) {
                    void enableNotifications();
                  } else {
                    update(key, value);
                  }
                }}
              />
            </SettingRow>
          );
        })}
        <SettingRow
          label={FINISH_NOTIFICATION_TEST_ACTION.label}
          description={FINISH_NOTIFICATION_TEST_ACTION.description}
          highlighted={testHighlighted}
        >
          <Button
            size="sm"
            disabled={testing}
            onClick={() => {
              void sendTest();
            }}
          >
            {testing ? 'Sending…' : 'Test'}
          </Button>
        </SettingRow>
      </Card>
    </div>
  );
}
