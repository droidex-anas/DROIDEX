import { useCallback, useState } from 'react';
import { Archive, ArchiveRestore, Trash } from '@droidex/icons';
import { shallowEqual, useStoreDispatch, useStoreSelector } from '../hooks/useStore';
import { archivedChats, chatDisplayTitle } from '../lib/chatMetadata';
import { formatRelativeTime } from '../lib/time';
import { workspaceName } from '../lib/workspaces';
import { Button } from './ui/Button';
import { EmptyState } from './ui/EmptyState';
import { PageHeader } from './ui/Page';

// Settings > Archived chats: chats hidden from the sidebar live here. Restore
// brings a chat back to the normal list; delete removes it from the app
// permanently. Both are app-level metadata only — the underlying conversation
// data is never touched.
export function ArchivedChatsSettings() {
  const dispatch = useStoreDispatch();
  const { sessionOrder, sessions, chatMetadata } = useStoreSelector(
    (state) => ({
      sessionOrder: state.sessionOrder,
      sessions: state.sessions,
      chatMetadata: state.chatMetadata,
    }),
    shallowEqual,
  );
  const [confirmingDelete, setConfirmingDelete] = useState<string | null>(null);
  // `from` names the row whose action moved focus, so a repeated target still
  // gets a fresh key and its autoFocus fires again.
  const [focusTarget, setFocusTarget] = useState<
    | { kind: 'row'; appSessionId: string; control: 'restore' | 'delete'; from: string }
    | { kind: 'empty' }
    | null
  >(null);
  const focusEmptyState = useCallback(
    (node: HTMLDivElement | null) => {
      if (focusTarget?.kind === 'empty') node?.focus();
    },
    [focusTarget],
  );
  const rows = archivedChats(sessionOrder.map((id) => sessions[id]).filter(Boolean), chatMetadata);
  const now = Date.now();

  const focusNeighborOfRemoved = (
    index: number,
    removedId: string,
    control: 'restore' | 'delete',
  ) => {
    const neighbor = rows.at(index + 1) ?? (index > 0 ? rows.at(index - 1) : undefined);
    setFocusTarget(
      neighbor
        ? {
            kind: 'row',
            appSessionId: neighbor.session.appSessionId,
            control,
            from: removedId,
          }
        : { kind: 'empty' },
    );
  };

  return (
    <div>
      <PageHeader
        title="Archived chats"
        description="Hidden from your sidebar. Restore a chat to bring it back, or delete it for good."
      />
      {rows.length === 0 ? (
        <EmptyState
          tabIndex={-1}
          ref={focusEmptyState}
          icon={Archive}
          title="No archived chats"
          description="Chats you archive from the sidebar show up here."
        />
      ) : (
        <div className="overflow-hidden rounded-xl bg-surface shadow-lg">
          {rows.map(({ session, archivedAt }, index) => {
            const title = chatDisplayTitle(session, chatMetadata[session.appSessionId]);
            const rowFocus =
              focusTarget?.kind === 'row' && focusTarget.appSessionId === session.appSessionId
                ? focusTarget
                : null;
            return (
              <div
                key={session.appSessionId}
                data-testid="archived-chat-row"
                className="flex items-center gap-3 px-4 py-3.5"
              >
                <div className="min-w-0 flex-1">
                  <div className="truncate text-body text-primary">{title}</div>
                  <div className="mt-0.5 truncate text-caption tabular-nums text-muted">
                    Archived {formatRelativeTime(archivedAt, now)}
                    {session.cwd ? ` · ${workspaceName(session.cwd)}` : ''}
                  </div>
                </div>
                {/* Distinct keys force a remount so the targeted button's autoFocus fires. */}
                {confirmingDelete === session.appSessionId ? (
                  <div key="confirmation" className="flex shrink-0 items-center gap-2">
                    <span aria-live="polite" className="text-caption text-danger">
                      Delete permanently?
                    </span>
                    <Button
                      variant="danger"
                      size="sm"
                      onClick={() => {
                        focusNeighborOfRemoved(index, session.appSessionId, 'delete');
                        dispatch({ type: 'DELETE_CHAT', appSessionId: session.appSessionId });
                        setConfirmingDelete(null);
                      }}
                    >
                      Delete
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      // The trash button unmounts when the confirm opens, so
                      // focus the safe action to keep keyboard users in place.
                      autoFocus
                      onClick={() => {
                        setFocusTarget({
                          kind: 'row',
                          appSessionId: session.appSessionId,
                          control: 'delete',
                          from: session.appSessionId,
                        });
                        setConfirmingDelete(null);
                      }}
                    >
                      Cancel
                    </Button>
                  </div>
                ) : (
                  <div
                    key={rowFocus ? `focus-${rowFocus.control}-from-${rowFocus.from}` : 'actions'}
                    className="flex shrink-0 items-center gap-1"
                  >
                    <Button
                      variant="ghost"
                      size="sm"
                      icon={ArchiveRestore}
                      title="Restore to sidebar"
                      aria-label={`Restore ${title}`}
                      autoFocus={rowFocus?.control === 'restore'}
                      onClick={() => {
                        focusNeighborOfRemoved(index, session.appSessionId, 'restore');
                        dispatch({ type: 'RESTORE_CHAT', appSessionId: session.appSessionId });
                        setConfirmingDelete(null);
                      }}
                    />
                    <Button
                      variant="danger"
                      size="sm"
                      icon={Trash}
                      title="Delete permanently"
                      aria-label={`Delete ${title} permanently`}
                      autoFocus={rowFocus?.control === 'delete'}
                      onClick={() => {
                        setFocusTarget(null);
                        setConfirmingDelete(session.appSessionId);
                      }}
                    />
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
