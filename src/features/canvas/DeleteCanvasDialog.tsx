// Delete canvas (spec §7): the user reviews what deleting it would end, then
// confirms that exact review. The sidecar refuses a review the canvas has moved
// past, and the dialog reads it again rather than deleting it unseen.

import { useEffect, useReducer, useRef } from 'react';
import { Button } from '../../components/ui/Button';
import { Dialog, DialogActions, DialogBody, DialogTitle } from '../../components/ui/Dialog';
import { useStoreSelector, type AppState } from '../../hooks/useStore';
import { chatDisplayTitle } from '../../lib/chatMetadata';
import { canvasClient } from './canvasClient';
import { canvasMessage, CanvasRequestError } from './client';
import { reduceCanvasRemoval, REVIEWING_REMOVAL } from './canvasState';
import type { CanvasRemovalPreview } from '@droidex/protocol';

export function DeleteCanvasDialog({
  canvasId,
  onClose,
  onDeleted,
}: {
  canvasId: string;
  onClose: () => void;
  onDeleted: (removed: CanvasRemovalPreview) => void;
}) {
  const [state, dispatch] = useReducer(reduceCanvasRemoval, REVIEWING_REMOVAL);
  const cancelRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (state.status !== 'reviewing') return;
    let active = true;
    canvasClient.removal.preview(canvasId).then(
      (preview) => {
        if (active) dispatch({ type: 'previewed', preview });
      },
      (error: unknown) => {
        if (active) dispatch({ type: 'preview-failed', message: canvasMessage(error) });
      },
    );
    return () => {
      active = false;
    };
  }, [canvasId, state.status]);

  const confirm = () => {
    if (state.status !== 'reviewed') return;
    const reviewed = state.preview;
    dispatch({ type: 'confirm' });
    canvasClient.removal.remove(reviewed).then(
      () => {
        onDeleted(reviewed);
      },
      (error: unknown) => {
        dispatch({
          type: 'remove-failed',
          changed: error instanceof CanvasRequestError && error.code === 'revision_conflict',
          message: canvasMessage(error),
        });
      },
    );
  };

  const preview = state.status === 'reviewed' || state.status === 'removing' ? state.preview : null;
  const notice = state.status === 'reviewing' || state.status === 'reviewed' ? state.notice : null;

  const removing = state.status === 'removing';

  return (
    <Dialog
      onClose={onClose}
      dismissible={!removing}
      initialFocusRef={cancelRef}
      aria-busy={removing}
    >
      <DialogTitle className="truncate">
        {preview ? `Delete “${preview.name}”?` : 'Delete canvas?'}
      </DialogTitle>
      <DialogBody className="flex flex-col gap-3">
        {state.status === 'reviewing' && (
          <p role="status" className="text-body text-muted">
            Checking what deleting it would end…
          </p>
        )}
        {state.status === 'unavailable' && (
          <p role="alert" className="text-body text-danger">
            {state.message}
          </p>
        )}
        {preview && <RemovalConsequences preview={preview} />}
        {notice && (
          <p role="alert" className="text-body text-danger">
            {notice}
          </p>
        )}
      </DialogBody>
      <DialogActions>
        <Button ref={cancelRef} variant="ghost" disabled={removing} onClick={onClose}>
          Cancel
        </Button>
        {state.status === 'unavailable' ? (
          <Button
            onClick={() => {
              dispatch({ type: 'review-again' });
            }}
          >
            Review again
          </Button>
        ) : (
          <Button
            variant="danger"
            busy={removing}
            disabled={state.status === 'reviewing'}
            onClick={confirm}
          >
            {removing ? 'Deleting…' : 'Delete canvas'}
          </Button>
        )}
      </DialogActions>
    </Dialog>
  );
}

function RemovalConsequences({ preview }: { preview: CanvasRemovalPreview }) {
  const attached = useStoreSelector(
    (current) => chatNames(current, preview.attachedAppSessionIds),
    sameChats,
  );
  const working = useStoreSelector(
    (current) => chatNames(current, preview.activeTurnAppSessionIds),
    sameChats,
  );
  const building = preview.buildingDesignIds.length;

  return (
    <div className="flex flex-col gap-2 text-body text-secondary">
      <p>Its frames and their history are deleted. Frames saved to the library stay.</p>
      {attached.length > 0 && (
        <ChatList
          heading={
            attached.length === 1
              ? 'This chat is left without a canvas:'
              : `These ${String(attached.length)} chats are left without a canvas:`
          }
          chats={attached}
        />
      )}
      {working.length > 0 && (
        <ChatList
          heading={
            working.length === 1
              ? 'An agent is working on it now; its turn loses the canvas:'
              : `Agents in ${String(working.length)} chats are working on it now; their turns lose the canvas:`
          }
          chats={working}
        />
      )}
      {building > 0 && (
        <p className="tabular-nums">
          {building === 1
            ? 'One frame is still building; its build stops.'
            : `${String(building)} frames are still building; their builds stop.`}
        </p>
      )}
    </div>
  );
}

interface NamedChat {
  appSessionId: string;
  name: string;
}

function ChatList({ heading, chats }: { heading: string; chats: NamedChat[] }) {
  return (
    <div>
      <p className="tabular-nums">{heading}</p>
      <ul className="mt-1 flex flex-col gap-0.5">
        {chats.map(({ appSessionId, name }) => (
          <li
            key={appSessionId}
            className="truncate rounded-md bg-elevated px-2.5 py-1 text-primary"
          >
            {name}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** A chat the session list does not hold belongs to another window, and is still counted. */
function chatNames(state: AppState, appSessionIds: string[]): NamedChat[] {
  return appSessionIds.map((appSessionId) => ({
    appSessionId,
    name:
      appSessionId in state.sessions
        ? chatDisplayTitle(state.sessions[appSessionId], state.chatMetadata[appSessionId])
        : 'A chat in another window',
  }));
}

function sameChats(left: NamedChat[], right: NamedChat[]): boolean {
  return (
    left.length === right.length &&
    left.every(
      (chat, index) =>
        chat.appSessionId === right[index].appSessionId && chat.name === right[index].name,
    )
  );
}
