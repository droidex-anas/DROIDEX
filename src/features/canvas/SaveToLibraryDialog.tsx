// Save to library (spec §7): the selected frame's current revision, kept under
// a name of the user's choosing. The item outlives the canvas it came from, and
// any canvas can start a frame from it.

import { useRef, useState } from 'react';
import { Button } from '../../components/ui/Button';
import { Dialog, DialogActions, DialogBody, DialogTitle } from '../../components/ui/Dialog';
import { Field, Input } from '../../components/ui/Field';
import { toast } from '../../lib/toast';
import { canvasClient } from './canvasClient';
import { canvasMessage, CanvasRequestError } from './client';
import { frameTile, LIBRARY_THUMBNAIL_WIDTH_PX } from './frameTile';
import type { RevisionRef } from '@droidex/protocol';
import { MAX_FRAME_NAME_LENGTH } from './wireValidation';

export function SaveToLibraryDialog({
  canvasId,
  revision,
  frameName,
  onClose,
}: {
  canvasId: string;
  revision: RevisionRef;
  frameName: string;
  onClose: () => void;
}) {
  const [name, setName] = useState(frameName);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Kept until the sidecar answers, so saving again after a lost reply finds
  // the item that save made; a new name is a new item.
  const mutationId = useRef(crypto.randomUUID());
  const nameRef = useRef<HTMLInputElement>(null);
  const trimmed = name.trim();

  const save = async () => {
    if (pending || trimmed === '') return;
    setPending(true);
    setError(null);
    try {
      const thumbnail = await frameTile(canvasId, revision, LIBRARY_THUMBNAIL_WIDTH_PX).catch(
        (failure: unknown) => {
          // A save without a picture is still a save; the picker says it has none.
          console.error('A library thumbnail could not be made:', failure);
          return null;
        },
      );
      await canvasClient.library.save(mutationId.current, canvasId, revision, trimmed, thumbnail);
      toast.success(`Saved “${trimmed}” to the library.`);
      onClose();
    } catch (failure) {
      // A refusal saved nothing, so the next attempt is a new item.
      if (failure instanceof CanvasRequestError) mutationId.current = crypto.randomUUID();
      setError(canvasMessage(failure));
      setPending(false);
    }
  };

  return (
    <Dialog onClose={onClose} dismissible={!pending} initialFocusRef={nameRef} aria-busy={pending}>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
        className="flex min-h-0 flex-col"
      >
        <DialogTitle>Save to library</DialogTitle>
        <p className="mt-1 text-body text-secondary">
          Any canvas can start a frame from it, and it stays if this canvas is deleted.
        </p>
        <DialogBody className="flex flex-col gap-4">
          <Field label="Name">
            <Input
              ref={nameRef}
              value={name}
              maxLength={MAX_FRAME_NAME_LENGTH}
              disabled={pending}
              onChange={(event) => {
                setName(event.target.value);
                mutationId.current = crypto.randomUUID();
              }}
              onFocus={(event) => {
                event.target.select();
              }}
            />
          </Field>
          {error && (
            <p role="alert" className="text-body text-danger">
              {error}
            </p>
          )}
        </DialogBody>
        <DialogActions>
          <Button variant="ghost" disabled={pending} onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" busy={pending} disabled={trimmed === ''}>
            {pending ? 'Saving…' : 'Save'}
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}
