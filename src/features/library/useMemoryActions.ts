import { useState } from 'react';
import type {
  LibraryHarnessKey,
  LibrarySnapshot,
  MemoryEntry,
  MemoryGroupTarget,
  MemoryKind,
  MemoryScope,
} from '@droidex/protocol';
import { toast } from '../../lib/toast';
import {
  answerMemorySuggestion,
  createLibraryMemory,
  deleteLibraryMemory,
  deleteLibraryMemoryGroup,
  undoAgentMemoryChange,
  updateLibraryMemory,
  updateLibraryProfile,
} from './libraryClient';
import type { QuickMemoryInput } from './UnifiedMemoryView';

export interface MemoryEditorDraft {
  id?: string;
  scope: MemoryScope;
  kind: MemoryKind;
  text: string;
  whenCondition?: string;
  topics: string[];
  personal: boolean;
  workspaceKey?: string;
  workspaceLabel?: string;
  projectId?: string;
  projectTitle?: string;
}

export function useMemoryActions(
  snapshot: LibrarySnapshot | null,
  setSnapshot: (next: LibrarySnapshot) => void,
  options?: { toastOnProfileSave?: boolean },
) {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [savingDialog, setSavingDialog] = useState(false);

  // These report their own failure and resolve to whether they worked, so an
  // editor keeps what was typed when they did not.
  const handleUpdateProfile = async (patch: {
    preferredName?: string;
    howToAddress?: string;
    timezone?: string;
    roleTitle?: string;
    workingStyle?: string;
  }): Promise<boolean> => {
    try {
      setSnapshot(await updateLibraryProfile(patch));
      if (options?.toastOnProfileSave) toast.success('Personalisation saved');
      return true;
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : 'Could not save your profile.');
      return false;
    }
  };

  const handleQuickCreateMemory = async (draft: QuickMemoryInput): Promise<boolean> => {
    try {
      setSnapshot(await createLibraryMemory(draft));
      toast.success('Memory saved');
      return true;
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : 'Could not save memory.');
      return false;
    }
  };

  const handleSaveMemory = async (draft: MemoryEditorDraft, onDone?: () => void) => {
    setSavingDialog(true);
    try {
      const next = draft.id
        ? await updateLibraryMemory({
            id: draft.id,
            scope: draft.scope,
            kind: draft.kind,
            text: draft.text,
            whenCondition: draft.whenCondition ?? null,
            topics: draft.topics,
            personal: draft.personal,
            workspaceKey: draft.workspaceKey ?? null,
            workspaceLabel: draft.workspaceLabel ?? null,
            projectId: draft.projectId ?? null,
            projectTitle: draft.projectTitle ?? null,
          })
        : await createLibraryMemory(draft);
      setSnapshot(next);
      onDone?.();
      toast.success(draft.id ? 'Memory updated' : 'Memory saved');
    } finally {
      setSavingDialog(false);
    }
  };

  const handleToggleRetire = async (entry: MemoryEntry) => {
    setBusyId(entry.id);
    try {
      const nextStatus = entry.status === 'retired' ? 'active' : 'retired';
      const next = await updateLibraryMemory({ id: entry.id, status: nextStatus });
      setSnapshot(next);
      toast.success(nextStatus === 'retired' ? 'Memory retired' : 'Memory reactivated');
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : 'Could not update memory.');
    } finally {
      setBusyId(null);
    }
  };

  const handleUndoAgentChange = async (id: string) => {
    try {
      setSnapshot(await undoAgentMemoryChange(id));
      toast.success('Change undone');
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : 'Could not undo the change.');
    }
  };

  const handleAnswerSuggestion = async (id: string, accept: boolean) => {
    try {
      setSnapshot(await answerMemorySuggestion(id, accept));
      if (accept) toast.success('Memory updated');
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : 'Could not save your answer.');
    }
  };

  const handleDeleteMemory = async (id: string) => {
    setBusyId(id);
    try {
      const next = await deleteLibraryMemory(id);
      setSnapshot(next);
      toast.success('Memory deleted');
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : 'Could not delete memory.');
    } finally {
      setBusyId(null);
    }
  };

  const handleDeleteGroup = async (target: MemoryGroupTarget, label: string): Promise<boolean> => {
    try {
      const next = await deleteLibraryMemoryGroup(target);
      setSnapshot(next);
      toast.success(`Deleted ${label}`);
      return true;
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : 'Could not delete section.');
      return false;
    }
  };

  const handleToggleHarnessOnly = async (harness: LibraryHarnessKey, enabled: boolean) => {
    if (!snapshot) return;
    try {
      const next = await updateLibraryProfile({
        libraryOnlyHarnesses: {
          ...snapshot.profile.libraryOnlyHarnesses,
          [harness]: enabled,
        },
      });
      setSnapshot(next);
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : 'Could not update harness preference.');
    }
  };

  return {
    busyId,
    savingDialog,
    handleUpdateProfile,
    handleQuickCreateMemory,
    handleSaveMemory,
    handleToggleRetire,
    handleUndoAgentChange,
    handleAnswerSuggestion,
    handleDeleteMemory,
    handleDeleteGroup,
    handleToggleHarnessOnly,
  };
}
