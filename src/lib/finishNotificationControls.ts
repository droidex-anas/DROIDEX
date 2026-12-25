// Single source of truth for Settings → Notifications rows and search keywords.

export const FINISH_NOTIFICATION_TOGGLES = [
  {
    key: 'inApp' as const,
    label: 'In-app notifications',
    description:
      'While you are in DROIDEX, show a card at the top right when another chat finishes, fails or needs you.',
    keywords: [
      'approval',
      'question',
      'failed',
      'in app',
      'card',
      'foreground',
      'focused',
      'interrupt',
      'pop up',
    ],
    needsMaster: false,
  },
  {
    key: 'enabled' as const,
    label: 'Desktop notifications',
    description: 'Show a desktop banner for the same news while DROIDEX is in the background.',
    keywords: ['finish', 'finished', 'banner', 'desktop notification', 'alert', 'notify'],
    needsMaster: false,
  },
  {
    key: 'playSound' as const,
    label: 'Play notification sound',
    description: 'Use the system notification sound with a desktop banner.',
    keywords: ['play sound', 'sound', 'audio', 'chime', 'silent', 'volume'],
    needsMaster: true,
  },
  {
    key: 'notifyActiveSession' as const,
    label: 'Notify for the open chat',
    description: 'Also show a desktop banner for the chat you left open. Off = only other chats.',
    keywords: ['open chat', 'active chat', 'current session', 'active session'],
    needsMaster: true,
  },
] as const;

export const FINISH_NOTIFICATION_TEST_ACTION = {
  label: 'Send test desktop notification',
  description: 'Verify system permission and sound. Always shows, even in the foreground.',
  keywords: ['test notification', 'test banner', 'permission', 'try notification', 'always shows'],
} as const;
