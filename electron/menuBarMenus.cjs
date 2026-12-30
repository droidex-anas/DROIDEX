// The two native menus under the menu bar items.
const MAX_TITLE_CHARS = 44;
const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

/** The chats the menu lists, checked. */
function menuBarChats(payload) {
  if (!Array.isArray(payload)) throw new Error('Menu bar chats must be an array.');
  return payload.map((chat) => {
    if (
      typeof chat?.appSessionId !== 'string' ||
      !chat.appSessionId ||
      typeof chat.title !== 'string' ||
      (chat.project !== null && typeof chat.project !== 'string') ||
      !Number.isFinite(chat.updatedAt)
    ) {
      throw new Error('A menu bar chat is invalid.');
    }
    const { appSessionId, title, project, updatedAt } = chat;
    return { appSessionId, title, project, updatedAt };
  });
}

function shortAge(updatedAt, now) {
  const age = now - updatedAt;
  if (age < MINUTE_MS) return 'now';
  if (age < HOUR_MS) return `${Math.floor(age / MINUTE_MS)}m`;
  if (age < DAY_MS) return `${Math.floor(age / HOUR_MS)}h`;
  return `${Math.floor(age / DAY_MS)}d`;
}

// A lone & marks the next letter as a shortcut and does not show.
function menuLabel(text) {
  const chars = Array.from(text.replace(/\s+/g, ' ').trim());
  const label =
    chars.length > MAX_TITLE_CHARS
      ? `${chars
          .slice(0, MAX_TITLE_CHARS - 1)
          .join('')
          .trimEnd()}…`
      : chars.join('');
  return label.replaceAll('&', '&&');
}

function chatItems(chats, now, openChat) {
  if (chats.length === 0) return [{ label: 'No recent chats', enabled: false }];
  return [...Map.groupBy(chats, (chat) => chat.project)].flatMap(([project, grouped]) => [
    { type: 'header', label: project === null ? 'Chats' : menuLabel(project), enabled: false },
    ...grouped.map((chat) => ({
      label: menuLabel(chat.title) || 'Untitled chat',
      badge: { type: 'none', content: shortAge(chat.updatedAt, now) },
      click: () => openChat(chat.appSessionId),
    })),
  ]);
}

function appMenuTemplate({ chats, now, newChat, openChat, openApp, quit }) {
  return [
    { label: 'New Chat', click: newChat },
    { type: 'separator' },
    ...chatItems(chats, now, openChat),
    { type: 'separator' },
    { label: 'Open DROIDEX', click: openApp },
    { label: 'Quit DROIDEX', click: quit },
  ];
}

function botMenuTemplate({ botSize, openInApp, setBotSize, remove }) {
  const sizeItem = (label, size) => ({
    label,
    type: 'radio',
    checked: botSize === size,
    click: () => setBotSize(size),
  });
  return [
    { label: 'Open in DROIDEX', click: openInApp },
    { type: 'separator' },
    {
      label: 'Appearance',
      submenu: [sizeItem('Compact', 'compact'), sizeItem('Expanded', 'expanded')],
    },
    { type: 'separator' },
    { label: 'Remove from Menu Bar', click: remove },
  ];
}

module.exports = { appMenuTemplate, botMenuTemplate, menuBarChats };
