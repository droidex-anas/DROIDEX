import { useState, type RefObject } from 'react';
import {
  canStandAlone,
  chatStarter,
  nestChats,
  nestingLoops,
  type ChatPlaces,
  type SessionSummary,
} from '@droidex/protocol';
import { PROVIDER_MARKS } from '../features/providers/providerIdentity';
import { useStoreApi, type AppState } from '../hooks/useStore';
import { chatDisplayTitle, isChatHidden, type ChatMetadataMap } from '../lib/chatMetadata';
import { organizeChat } from '../lib/commands';
import { isListedChat } from '../lib/listedChats';
import { searchItems } from '../lib/searchMatch';
import type { SessionWorkspaceContext } from '../lib/workspaces';
import { ModelIcon } from './ModelIcon';
import { Menu } from './ui/Menu';
import { Picker, usePicker } from './ui/Picker';
import { Popover } from './ui/Popover';
import type { AnchorPoint } from './ui/usePopoverPosition';

// Rows mounted at once; a search reaches the rest.
const SHOWN_CHATS = 50;

interface TargetsProps {
  appSessionId: string;
  workspaceFor: (cwd: string) => SessionWorkspaceContext;
  onClose: () => void;
}

/** Chooses the chat another one is nested under, in place of the menu that opened it. */
export default function NestChatPicker({
  open,
  anchorRef,
  anchorPoint,
  ...targets
}: TargetsProps & {
  open: boolean;
  anchorRef: RefObject<HTMLElement | null>;
  anchorPoint?: AnchorPoint;
}) {
  return (
    <Popover
      open={open}
      onClose={targets.onClose}
      anchorRef={anchorRef}
      anchorPoint={anchorPoint}
      label="Nest under"
      width={300}
    >
      <NestTargets {...targets} />
    </Popover>
  );
}

function NestTargets({ appSessionId, workspaceFor, onClose }: TargetsProps) {
  const store = useStoreApi();
  // Read once, so the list holds still while chats work.
  const [targets] = useState(() => nestTargets(store.getState(), appSessionId, workspaceFor));
  const [query, setQuery] = useState('');
  const matches = searchItems(query, targets, ({ title, workspace }) => [title, workspace]);
  const shown = matches.slice(0, SHOWN_CHATS);
  const picker = usePicker(shown.length, 0);
  return (
    <Picker state={picker}>
      <Picker.Search
        value={query}
        onChange={(event) => {
          setQuery(event.target.value);
        }}
        placeholder="Nest under…"
        aria-label="Search chats"
      />
      <Picker.List label="Chats" className="max-h-72">
        {shown.map(({ chat, title, workspace }, index) => (
          <Picker.Option
            key={chat.appSessionId}
            index={index}
            onSelect={() => {
              onClose();
              organizeChat(appSessionId, { kind: 'nest', under: chat.appSessionId });
            }}
          >
            <span className="flex w-icon-md shrink-0 justify-center text-muted">
              <ModelIcon provider={PROVIDER_MARKS[chat.provider]} size={14} />
            </span>
            <Menu.Text description={workspace}>{title}</Menu.Text>
          </Picker.Option>
        ))}
        {matches.length === 0 && <Menu.Note>No chats match</Menu.Note>}
        {matches.length > shown.length && <Menu.Note>Search to find older chats</Menu.Note>}
      </Picker.List>
    </Picker>
  );
}

/** The rows of the main list a chat can go under, newest first. */
function nestTargets(
  state: Pick<AppState, 'sessions' | 'chatMetadata'>,
  appSessionId: string,
  workspaceFor: (cwd: string) => SessionWorkspaceContext,
) {
  const sessions: Partial<Record<string, SessionSummary>> = state.sessions;
  const metadata: Partial<ChatMetadataMap> = state.chatMetadata;
  const places: ChatPlaces<SessionSummary> = {
    organization: (id) => metadata[id],
    isFolderOpen: (chat) => workspaceFor(chat.cwd).kind !== 'folder',
  };
  const listed = Object.values(state.sessions)
    .filter((chat) => isListedChat(chat) && !isChatHidden(metadata[chat.appSessionId]))
    .sort((a, b) => b.updatedAt - a.updatedAt);
  const { rows, nested } = nestChats(listed, places);
  return rows
    .filter(
      (row) =>
        canStandAlone(row, places) &&
        !nested.get(row.appSessionId)?.some((chat) => chat.appSessionId === appSessionId) &&
        !nestingLoops(appSessionId, row.appSessionId, places.organization, (id) =>
          chatStarter(sessions[id]),
        ),
    )
    .map((chat) => {
      const workspace = workspaceFor(chat.cwd);
      return {
        chat,
        title: chatDisplayTitle(chat, metadata[chat.appSessionId]),
        workspace: workspace.kind === 'none' ? '' : workspace.workspaceName,
      };
    });
}
