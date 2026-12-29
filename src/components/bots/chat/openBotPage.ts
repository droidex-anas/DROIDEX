import { openBotChat } from '../botChatOpen';
import { showPage } from './botUi';

/** Opens the bot's chat with a page of its browser, or of one of its agents', beside it. */
export function openBotPage(chat: string): void {
  openBotChat();
  showPage({ kind: 'browser', chat });
}
