// Edge-to-edge modal shell for opening an artifact directly from an in-chat
// card (`ChatArtifactCard`) without leaving the current conversation.

import { useEffect } from 'react';
import type { ArtifactRecord } from '@droidex/protocol';
import { ArtifactWorkspaceView } from './ArtifactWorkspaceView';

interface ArtifactViewerDialogProps {
  artifact: ArtifactRecord;
  objectUrl: (id: string, options?: { version?: number; download?: boolean }) => string | null;
  onUpdate: (patch: {
    id: string;
    title?: string;
    content?: string;
    tags?: string[];
    pinned?: boolean;
    archived?: boolean;
    note?: string;
    restoreVersion?: number;
  }) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
  onAddToChat: (artifact: ArtifactRecord, content?: string) => void;
  onClose: () => void;
}

export function ArtifactViewerDialog({
  artifact,
  objectUrl,
  onUpdate,
  onDelete,
  onAddToChat,
  onClose,
}: ArtifactViewerDialogProps) {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [onClose]);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={artifact.title}
      className="fixed inset-0 z-50 flex items-center justify-center bg-bg/75 p-4 backdrop-blur-sm sm:p-6"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="flex h-full max-h-screen w-full max-w-6xl flex-col overflow-hidden rounded-2xl bg-bg shadow-xl">
        <ArtifactWorkspaceView
          key={artifact.id}
          artifact={artifact}
          objectUrl={objectUrl}
          onBack={onClose}
          onUpdate={onUpdate}
          onDelete={onDelete}
          onAddToChat={onAddToChat}
        />
      </div>
    </div>
  );
}
