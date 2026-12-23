import type { ReactNode } from 'react';
import { X } from '@droidex/icons';
import { Button } from '../ui/Button';
import { DialogTitle } from '../ui/Dialog';

/** The top of a dialog that shows one file or pasted text: what it is, then what it can do. */
export function ViewerHeader({
  title,
  meta,
  onClose,
  children,
}: {
  title: string;
  meta: string;
  onClose: () => void;
  children?: ReactNode;
}) {
  return (
    <div className="flex items-start gap-1">
      <div className="mr-1 min-w-0 flex-1">
        <DialogTitle className="truncate">{title}</DialogTitle>
        <p className="mt-0.5 truncate text-caption tabular-nums text-muted">{meta}</p>
      </div>
      {children}
      <Button variant="ghost" size="sm" icon={X} aria-label="Close" onClick={onClose} />
    </div>
  );
}
