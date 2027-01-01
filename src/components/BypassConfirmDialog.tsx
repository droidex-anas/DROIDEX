import { useId, useRef } from 'react';
import { AlertTriangle } from '@droidex/icons';

import type { BypassConfirmScope } from './AutonomySelector';
import { Button } from './ui/Button';
import { Dialog, DialogActions, DialogTitle } from './ui/Dialog';

const CHAT_BYPASS_COPY =
  'This chat will skip as many permission checks as its harness allows. Some actions can still ask.';

const BYPASS_CONFIRM_COPY: Record<BypassConfirmScope, string> = {
  draft: CHAT_BYPASS_COPY,
  session: CHAT_BYPASS_COPY,
  settings:
    'New sessions will skip as many permission checks as their harness allows. Some actions can still ask.',
  teammate:
    'This teammate will skip as many permission checks as its harness allows. Some actions can still ask.',
  automation:
    'Runs of this automation will skip as many permission checks as the harness allows. Some actions can still ask.',
  bot: 'This agent will run without asking, except to merge into main.',
};

export interface BypassConfirmDialogProps {
  scope: BypassConfirmScope;
  onCancel: () => void;
  onConfirm: () => void;
}

export default function BypassConfirmDialogContent({
  scope,
  onCancel,
  onConfirm,
}: BypassConfirmDialogProps) {
  const cancelRef = useRef<HTMLButtonElement>(null);
  const descriptionId = useId();
  return (
    <Dialog
      role="alertdialog"
      size="confirm"
      onClose={onCancel}
      initialFocusRef={cancelRef}
      aria-describedby={descriptionId}
    >
      <DialogTitle>Enable bypass permissions?</DialogTitle>
      <p id={descriptionId} className="mt-3 text-body text-secondary">
        {BYPASS_CONFIRM_COPY[scope]}
      </p>
      <div className="mt-4 flex items-start gap-3 rounded-lg bg-danger-soft p-4">
        <AlertTriangle className="mt-0.5 size-icon-sm shrink-0 text-danger" aria-hidden="true" />
        <p className="text-body text-secondary">
          Commands, file edits, and destructive actions can run without asking you first. Only use
          this in a workspace you trust.
        </p>
      </div>
      <DialogActions>
        <Button ref={cancelRef} variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
        <Button variant="danger" onClick={onConfirm}>
          Enable bypass
        </Button>
      </DialogActions>
    </Dialog>
  );
}
