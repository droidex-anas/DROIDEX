import { useState } from 'react';
import { ChevronRight, Worktree } from '@droidex/icons';
import { Expand } from './transcript/primitives';
import { ToolPanel } from './transcript/row';

// Where the chat is working, as one small quiet line above the reply; the
// worktree's path is one click away.
export function WorktreeCreatedCard({ path }: { path: string }) {
  const [open, setOpen] = useState(false);

  return (
    <div>
      <button
        type="button"
        onClick={() => {
          setOpen((value) => !value);
        }}
        aria-expanded={open}
        className="flex items-center gap-1 text-label text-muted transition-colors hover:text-secondary"
      >
        <Worktree className="size-icon-sm" /> Worktree created
        <ChevronRight
          className={`size-icon-sm shrink-0 opacity-60 transition-transform duration-quick ${open ? 'rotate-90' : ''}`}
        />
      </button>
      <Expand open={open}>
        <ToolPanel className="mt-2 text-body text-secondary">
          <div>Preparing worktree (detached HEAD)</div>
          <div className="break-all">Worktree created at {path}</div>
        </ToolPanel>
      </Expand>
    </div>
  );
}
