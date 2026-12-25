import { useRef, type ReactNode } from 'react';
import { ArrowLeft, Check, X } from '@droidex/icons';
import { PAGE_DIALOGS_ID } from '../../../lib/browserHost';
import { Button } from '../../ui/Button';
import { Dialog, DialogTitle } from '../../ui/Dialog';
import { WorkspaceHeaderButton } from '../../WorkspaceHeaderButton';

/**
 * A page you took to yourself, over everything: its address, the page as large
 * as it goes, and the way to hand it back.
 */
export function BrowserWindow({
  name,
  address,
  canGoBack,
  onBack,
  page,
  onClose,
  onHandBack,
}: {
  /** Who gets it back. */
  name: string;
  address: ReactNode;
  canGoBack: boolean;
  onBack: () => void;
  page: ReactNode;
  /** Puts the window away; the page stays yours. */
  onClose: () => void;
  onHandBack: () => void;
}) {
  // The page takes the keyboard on your first click, so no button waits for a stray Enter.
  const body = useRef<HTMLDivElement>(null);
  return (
    <Dialog
      size="full"
      onClose={onClose}
      initialFocusRef={body}
      container={document.getElementById(PAGE_DIALOGS_ID)}
      className="gap-4"
    >
      <DialogTitle className="sr-only">Its browser, in your hands</DialogTitle>
      <header className="flex shrink-0 items-center gap-2">
        <WorkspaceHeaderButton
          label="Back"
          icon={ArrowLeft}
          disabled={!canGoBack}
          onClick={onBack}
        />
        {address}
        <WorkspaceHeaderButton label="Close" icon={X} onClick={onClose} />
      </header>
      <div
        ref={body}
        tabIndex={-1}
        className="flex min-h-0 flex-1 overflow-hidden rounded-md outline-none"
      >
        {page}
      </div>
      <footer className="flex shrink-0 items-center gap-3 pl-2">
        <p className="min-w-0 flex-1 text-pretty text-body text-secondary">
          Only you can see and use this page. {name} goes on when you hand it back.
        </p>
        <Button variant="primary" icon={Check} onClick={onHandBack}>
          Hand back
        </Button>
      </footer>
    </Dialog>
  );
}
