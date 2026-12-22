import type { ChatOrganization } from '@droidex/protocol';
import type { Action, AppState } from '../hooks/useStore';
import { chatOrganization } from '../lib/chatMetadata';

/** The sidecar's broadcast once it applied `change` to one chat of `state`. */
export function organized(state: AppState, appSessionId: string, change: ChatOrganization): Action {
  const chats = chatOrganization(state.chatMetadata);
  return {
    type: 'chats.organization',
    imported: true,
    chats: { ...chats, [appSessionId]: { ...chats[appSessionId], ...change } },
  };
}
