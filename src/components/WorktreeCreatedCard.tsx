import { useState } from 'react';
import { ChevronDown, Worktree } from '@droidex/icons';
import { ToolPanel } from './transcript/row';

export function WorktreeCreatedCard({ path }: { path: string }) {
  const [open, setOpen] = useState(true);

  return (
    <div className="text-muted">
      <button
        type="button"
        onClick={() => {
          setOpen((value) => !value);
        }}
        aria-expanded={open}
        className="group flex items-center gap-2 text-left transition-colors hover:text-secondary"
      >
        <Worktree className="size-icon-md shrink-0" />
        <span className="text-body-strong">Worktree created</span>
        <ChevronDown className={`size-icon-sm transition-transform ${open ? '' : '-rotate-90'}`} />
      </button>
      {open && (
        <ToolPanel className="mt-2 text-body text-secondary">
          <div>Preparing worktree (detached HEAD)</div>
          <div className="break-all">Worktree created at {path}</div>
        </ToolPanel>
      )}
    </div>
  );
}
