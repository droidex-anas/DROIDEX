import { useEffect, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import {
  canStandAlone,
  chatStarter,
  nestChats,
  nestingLoops,
  type ChatPlaces,
  type SessionSummary,
} from '@droidex/protocol';
import { useStoreApi, type AppState } from '../hooks/useStore';
import { useViewportLayout } from '../hooks/useViewportLayout';
import { chatDisplayTitle, isChatHidden, type ChatMetadataMap } from '../lib/chatMetadata';
import { organizeChat } from '../lib/commands';
import { isListedChat } from '../lib/listedChats';
import { searchItems } from '../lib/searchMatch';
import type { SessionWorkspaceContext } from '../lib/workspaces';
import { Menu } from './ui/Menu';
import { Picker, usePicker } from './ui/Picker';
import { Popover } from './ui/Popover';
import type { AnchorPoint } from './ui/usePopoverPosition';
import { useScrolling } from './ui/useScrolling';

// Rows mounted at once; a search reaches the rest.
const SHOWN_CHATS = 50;
const PANEL_WIDTH = 320;
const PANEL_WIDTH_CSS = `min(${String(PANEL_WIDTH)}px, var(--available-width, ${String(PANEL_WIDTH)}px))`;
// 6px parent menu padding plus the 4px gap between layers.
const SIDE_OFFSET_PX = 10;

interface TargetsProps {
  appSessionId: string;
  workspaceFor: (cwd: string) => SessionWorkspaceContext;
  /** Non-zero when opened by click or keyboard; incremented to re-focus search. */
  focusToken?: number;
  onSelectDone: () => void;
  onBack?: () => void;
}

/** Side panel anchored beside the "Nest under" row while the chat menu stays open. */
export function NestChatSubmenu({
  open,
  triggerRef,
  panelRef,
  focusToken,
  appSessionId,
  workspaceFor,
  onBack,
  onSelectDone,
}: {
  open: boolean;
  triggerRef: RefObject<HTMLElement | null>;
  panelRef: RefObject<HTMLDivElement | null>;
  focusToken: number;
  appSessionId: string;
  workspaceFor: (cwd: string) => SessionWorkspaceContext;
  onBack: () => void;
  onSelectDone: () => void;
}) {
  return (
    <Popover
      ref={panelRef}
      open={open}
      onClose={onBack}
      anchorRef={triggerRef}
      placement="right-start"
      offsetPx={SIDE_OFFSET_PX}
      autoFocus={false}
      label="Nest under"
      width={PANEL_WIDTH_CSS}
      onContextMenu={(event) => {
        event.preventDefault();
      }}
      onKeyDown={(event) => {
        event.stopPropagation();
      }}
    >
      <NestTargets
        appSessionId={appSessionId}
        workspaceFor={workspaceFor}
        focusToken={focusToken}
        onBack={onBack}
        onSelectDone={onSelectDone}
      />
    </Popover>
  );
}

/** Standalone sheet/popover picker used on phones where no side panel fits. */
export function NestChatSheet({
  open,
  anchorRef,
  anchorPoint,
  appSessionId,
  workspaceFor,
  onClose,
}: {
  open: boolean;
  anchorRef: RefObject<HTMLElement | null>;
  anchorPoint?: AnchorPoint;
  appSessionId: string;
  workspaceFor: (cwd: string) => SessionWorkspaceContext;
  onClose: () => void;
}) {
  return (
    <Popover
      open={open}
      onClose={onClose}
      anchorRef={anchorRef}
      anchorPoint={anchorPoint}
      label="Nest under"
      width={PANEL_WIDTH}
    >
      <NestTargets appSessionId={appSessionId} workspaceFor={workspaceFor} onSelectDone={onClose} />
    </Popover>
  );
}

function NestTargets({
  appSessionId,
  workspaceFor,
  focusToken = 0,
  onSelectDone,
  onBack,
}: TargetsProps) {
  const store = useStoreApi();
  const { touch } = useViewportLayout();
  // Read once per opening, so the list holds still while chats work.
  const [targets] = useState(() => nestTargets(store.getState(), appSessionId, workspaceFor));
  const [query, setQuery] = useState('');
  const [entered, setEntered] = useState(focusToken > 0);
  const searchRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  useScrolling(listRef);

  const matches = searchItems(query, targets, ({ title, workspace }) => [title, workspace]);
  const shown = matches.slice(0, SHOWN_CHATS);
  const start = shown.length > 0 && (entered || query.length > 0) ? 0 : -1;
  const picker = usePicker(shown.length, start);

  // Focus the search field when opened by click or keyboard (never on hover;
  // on touch focus the listbox instead so the on-screen keyboard stays closed).
  useEffect(() => {
    if (focusToken <= 0) return;
    setEntered(true);
    (touch ? listRef.current : searchRef.current)?.focus({ preventScroll: true });
  }, [focusToken, touch]);

  const selectChat = (targetId: string) => {
    onSelectDone();
    organizeChat(appSessionId, { kind: 'nest', under: targetId });
  };

  const handleBackKey = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.defaultPrevented || event.nativeEvent.isComposing) return;
    if (event.key === 'ArrowLeft' && onBack && !hasCaretOffset(event.target)) {
      event.preventDefault();
      onBack();
    }
  };

  return (
    <Picker state={picker}>
      <div
        className="flex min-h-0 flex-1 flex-col"
        onKeyDown={handleBackKey}
        onPointerEnter={(event) => {
          if (event.pointerType === 'touch') return;
          if (document.activeElement !== searchRef.current) {
            searchRef.current?.focus({ preventScroll: true });
          }
        }}
      >
        <Picker.Search
          ref={searchRef}
          bare
          autoFocus={false}
          value={query}
          onChange={(event) => {
            setEntered(true);
            setQuery(event.target.value);
          }}
          placeholder="Search chats"
          aria-label="Search chats"
          className="w-full"
        />
        <div className="h-px shrink-0 bg-divider" aria-hidden="true" />
        <Picker.List
          ref={listRef}
          label="Chats"
          tabIndex={-1}
          className="scroll-fade-y-end max-h-72"
        >
          {shown.map(({ chat, title, workspace }, index) => (
            <Picker.Option
              key={chat.appSessionId}
              index={index}
              onSelect={() => {
                selectChat(chat.appSessionId);
              }}
            >
              <span className="flex min-w-0 flex-1 items-baseline gap-3">
                <span className="min-w-0 flex-1 truncate" title={title}>
                  {title}
                </span>
                {workspace && (
                  <span
                    className="max-w-28 shrink-0 truncate text-right text-caption text-muted"
                    title={workspace}
                  >
                    {workspace}
                  </span>
                )}
              </span>
            </Picker.Option>
          ))}
          {matches.length === 0 && (
            <Menu.Note>
              {targets.length === 0 ? 'No other chats available' : 'No chats match'}
            </Menu.Note>
          )}
          {matches.length > shown.length && <Menu.Note>Search to find older chats</Menu.Note>}
        </Picker.List>
      </div>
    </Picker>
  );
}

function hasCaretOffset(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLInputElement &&
    ((target.selectionStart ?? 0) > 0 || (target.selectionEnd ?? 0) > 0)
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
