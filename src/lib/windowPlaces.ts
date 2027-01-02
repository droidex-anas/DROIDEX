import { closeBotChat } from '../components/bots/botChatOpen';
import { openBotPage } from '../components/bots/chat/openBotPage';
import { setReleaseNotesOpen } from '../features/release-notes/releaseNotesOpen';
import type { Action, AppState, SettingsRequest } from '../hooks/useStore';

// Another window sends the main one to a chat by its id, through the queue that
// opens a notification's chat. These ids stand for places there that are no
// chat; `isWindowPlace` in useFinishNotifications.ts knows them by their start.
const SETTINGS = 'droidex-place:settings:';
const BOT_PAGE = 'droidex-place:bot-page:';
const TEAMMATE = 'droidex-place:teammate:';
/** Sent by the Help menu, in electron/main.cjs. */
const RELEASE_NOTES = 'droidex-place:release-notes';

/** The Settings pages the bot's chat links to. */
const SETTINGS_PLACES: readonly SettingsRequest[] = [
  { tab: 'Suggestions' },
  { tab: 'Computer use' },
];

export function settingsPlace(tab: SettingsRequest['tab']): string {
  return SETTINGS + tab;
}

/** The page a chat of the bot's has open, beside the bot's chat. */
export function botPagePlace(chat: string): string {
  return BOT_PAGE + chat;
}

export function teammatePlace(teammateId: string): string {
  return TEAMMATE + teammateId;
}

export function openWindowPlace(
  id: string,
  { settingsOpen }: AppState,
  dispatch: (action: Action) => void,
): void {
  if (id.startsWith(BOT_PAGE)) {
    openBotPage(id.slice(BOT_PAGE.length));
    if (settingsOpen) dispatch({ type: 'TOGGLE_SETTINGS' });
    return;
  }
  if (id.startsWith(TEAMMATE)) {
    closeBotChat();
    dispatch({ type: 'OPEN_TEAMMATES', teammateId: id.slice(TEAMMATE.length) });
    if (settingsOpen) dispatch({ type: 'TOGGLE_SETTINGS' });
    return;
  }
  if (id === RELEASE_NOTES) {
    setReleaseNotesOpen(true);
    return;
  }
  const request = SETTINGS_PLACES.find(({ tab }) => settingsPlace(tab) === id);
  if (request) dispatch({ type: 'OPEN_SETTINGS', request });
}
