import { useCallback } from 'react';
import type { SetStateAction } from 'react';
import {
  EMPTY_COMPOSER_DRAFT,
  type ComposerDraft,
  type ComposerDraftKey,
  type ComposerDraftPastedText,
  type ComposerDraftPatch,
} from '../../features/composer-drafts/composerDrafts';
import {
  composerDraftStagingEntry,
  invalidateComposerDraftStaging,
  reserveComposerDraftSequence,
  type ComposerDraftStagingEntry,
} from '../../features/composer-drafts/composerDraftStaging';
import {
  useStoreApi,
  useStoreDispatch,
  useStoreSelector,
  type AppState,
} from '../../hooks/useStore';
import { discardAttachment, discardImage } from '../../lib/desktop';
import { isDurableAttachmentPath } from '../../lib/fileKind';
import { isImagePath } from '../../lib/localImage';
import type { CropRect, ImagePasteQuality } from '../../lib/images';
import type { PastedText } from '../../lib/pastedText';
import { toast } from '../../lib/toast';

const EMPTY_DRAFT = EMPTY_COMPOSER_DRAFT;

function isUpdater<T>(value: SetStateAction<T>): value is (current: T) => T {
  return typeof value === 'function';
}

function resolveAction<T>(value: SetStateAction<T>, current: T): T {
  return isUpdater(value) ? value(current) : value;
}

function insertOrdered<T extends { sequence: number }>(items: readonly T[], item: T): T[] {
  return [...items, item].sort((a, b) => a.sequence - b.sequence);
}

function draftFrom(state: AppState, key: string): ComposerDraft {
  return state.composerDrafts[key] ?? EMPTY_DRAFT;
}

/**
 * Controlled access to one keyed composer draft. Text and serializable attachment
 * metadata live in the root store; only promise lifecycles stay in the keyed
 * staging module, so a paste settles into the chat where it began.
 */
export function useComposerDraft(key: ComposerDraftKey, quality: ImagePasteQuality) {
  const store = useStoreApi();
  const dispatch = useStoreDispatch();
  const selected = useStoreSelector(
    (state) => state.composerDrafts[state.composerDraftAliases[key] ?? key],
  );
  const draft = selected ?? EMPTY_DRAFT;

  const write = useCallback(
    (targetKey: ComposerDraftKey, update: (draft: ComposerDraft) => ComposerDraftPatch) => {
      dispatch({ type: 'COMPOSER_EDIT', key: targetKey, update });
    },
    [dispatch],
  );
  const readKey = useCallback(
    (targetKey: ComposerDraftKey) => {
      const state = store.getState();
      return { state, key: state.composerDraftAliases[targetKey] ?? targetKey };
    },
    [store],
  );
  const stagingEntry = useCallback(
    (targetKey: ComposerDraftKey): ComposerDraftStagingEntry => {
      const held = readKey(targetKey);
      return composerDraftStagingEntry(held.key, draftFrom(held.state, held.key).nextSequence);
    },
    [readKey],
  );
  const writeKey = useCallback(
    (update: (draft: ComposerDraft) => ComposerDraftPatch) => {
      stagingEntry(key).revision += 1;
      write(key, update);
    },
    [key, stagingEntry, write],
  );
  const reserveSequence = useCallback(
    (targetKey = key, sequence?: number): number => {
      const entry = stagingEntry(targetKey);
      if (sequence === undefined) return reserveComposerDraftSequence(entry);
      entry.nextSequence = Math.max(entry.nextSequence, sequence + 1);
      return sequence;
    },
    [key, stagingEntry],
  );

  const setInput = useCallback(
    (value: SetStateAction<string>) => {
      writeKey((current) => ({ text: resolveAction(value, current.text) }));
    },
    [writeKey],
  );
  const setActiveSkills = useCallback(
    (value: SetStateAction<ComposerDraft['activeSkills']>) => {
      writeKey((current) => ({ activeSkills: resolveAction(value, current.activeSkills) }));
    },
    [writeKey],
  );
  const setVisualizeSelected = useCallback(
    (value: boolean) => {
      writeKey(() => ({ visualizeSelected: value }));
    },
    [writeKey],
  );

  const addPastedTexts = (texts: readonly PastedText[]) => {
    writeKey((current) => ({
      pastedTexts: [
        ...current.pastedTexts,
        ...texts.map((pasted) => ({ ...pasted, id: crypto.randomUUID() })),
      ],
    }));
  };
  const updatePastedText = (id: string, text: string) => {
    writeKey((current) => ({
      pastedTexts: current.pastedTexts.map((pasted) =>
        pasted.id === id ? { ...pasted, text } : pasted,
      ),
    }));
  };
  const removePastedText = (id: string) => {
    writeKey((current) => ({
      pastedTexts: current.pastedTexts.filter((pasted) => pasted.id !== id),
    }));
  };
  const replacePastedTexts = (texts: readonly PastedText[]) => {
    const replaced = texts.map((pasted) => ({ ...pasted, id: crypto.randomUUID() }));
    writeKey(() => ({ pastedTexts: replaced }));
    return replaced;
  };
  // One edited since the prompt was taken belongs to the next prompt, and an
  // edit replaces the item, so only the very items that were sent go.
  const clearSentPastedTexts = (sent: readonly ComposerDraftPastedText[]) => {
    write(key, (current) => ({
      pastedTexts: current.pastedTexts.filter((pasted) => !sent.includes(pasted)),
    }));
  };

  const attachPath = (path: string, sequence?: number) => {
    const seq = reserveSequence(key, sequence);
    writeKey((current) =>
      current.attachedFiles.some((file) => file.path === path)
        ? {}
        : {
            attachedFiles: insertOrdered(current.attachedFiles, { path, sequence: seq }),
            nextSequence: Math.max(current.nextSequence, seq + 1),
          },
    );
  };
  const removeAttachedPath = (path: string) => {
    writeKey((current) => ({
      attachedFiles: current.attachedFiles.filter((file) => file.path !== path),
    }));
  };
  const replaceAttachedPaths = (paths: readonly string[]) => {
    const entry = stagingEntry(key);
    const attachedFiles: ComposerDraft['attachedFiles'] = [];
    const images: ComposerDraft['images'] = [];
    const pastedFiles: ComposerDraft['pastedFiles'] = [];
    for (const path of paths) {
      const sequence = reserveComposerDraftSequence(entry);
      if (!isDurableAttachmentPath(path)) {
        attachedFiles.push({ path, sequence });
        continue;
      }
      const restored = { id: crypto.randomUUID(), path, sequence };
      if (isImagePath(path)) images.push(restored);
      // An empty name asks FileChip to resolve the object's stored original name.
      else pastedFiles.push({ ...restored, name: '' });
    }
    writeKey(() => ({
      attachedFiles,
      images,
      pastedFiles,
      nextSequence: entry.nextSequence,
    }));
  };
  const appendAttachedPaths = (paths: readonly string[]) => {
    const held = readKey(key);
    const entry = stagingEntry(key);
    let attachedFiles = [...draftFrom(held.state, held.key).attachedFiles];
    for (const path of paths) {
      if (attachedFiles.some((file) => file.path === path)) continue;
      attachedFiles = insertOrdered(attachedFiles, {
        path,
        sequence: reserveComposerDraftSequence(entry),
      });
    }
    writeKey(() => ({ attachedFiles, nextSequence: entry.nextSequence }));
  };

  const stageBlob = (
    kind: 'image' | 'file',
    blob: Blob,
    file: File | undefined,
    sequence?: number,
  ) => {
    const targetKey = key;
    const entry = stagingEntry(targetKey);
    entry.revision += 1;
    const seq = reserveSequence(targetKey, sequence);
    const stamp = entry.additions.stamp();
    void import('./composerDraftPaste')
      .then((module) => {
        module.stageDraftBlob({
          kind,
          targetKey,
          entry,
          stamp,
          blob,
          file,
          sequence: seq,
          quality,
          readKey,
          write,
        });
      })
      .catch(() => toast.error('Could not attach that ' + kind));
  };

  const removeOwned = (imageKind: boolean, id: string) => {
    const held = readKey(key);
    const current = draftFrom(held.state, held.key);
    const item = (imageKind ? current.images : current.pastedFiles).find(
      (entry) => entry.id === id,
    );
    if (!item) return;
    stagingEntry(key).settled.delete(item.sequence);
    writeKey((draft) =>
      imageKind
        ? { images: draft.images.filter((entry) => entry.id !== id) }
        : { pastedFiles: draft.pastedFiles.filter((entry) => entry.id !== id) },
    );
    void (imageKind ? discardImage : discardAttachment)(item.path);
  };
  const applyCrop = async (id: string, rect: CropRect) => {
    const targetKey = key;
    const entry = stagingEntry(targetKey);
    const held = readKey(targetKey);
    if (!draftFrom(held.state, held.key).images.some((image) => image.id === id)) return;
    entry.revision += 1;
    const { cropDraftImage } = await import('./composerDraftPaste');
    await cropDraftImage({ targetKey, entry, id, rect, quality, readKey, write });
  };

  const clearAndDiscardAttachments = () => {
    const held = readKey(key);
    const entry = stagingEntry(key);
    entry.settled.clear();
    invalidateComposerDraftStaging(held.key);
    const current = draftFrom(held.state, held.key);
    writeKey(() => ({ images: [], pastedFiles: [] }));
    for (const item of current.images) void discardImage(item.path);
    for (const item of current.pastedFiles) void discardAttachment(item.path);
  };
  const clearReady = (cutoff: number) => {
    const entry = stagingEntry(key);
    for (const sequence of entry.settled.keys()) {
      if (sequence < cutoff) entry.settled.delete(sequence);
    }
    write(key, (current) => ({
      images: current.images.filter((image) => image.sequence >= cutoff),
      pastedFiles: current.pastedFiles.filter((file) => file.sequence >= cutoff),
    }));
  };
  const resetSubmittedDraft = () => {
    write(key, () => ({
      text: '',
      activeSkills: [],
      visualizeSelected: false,
      attachedFiles: [],
    }));
  };

  const imagesReady = async (cutoff: number) => {
    const { draftImagesReady } = await import('./composerDraftPaste');
    return draftImagesReady(key, cutoff, readKey);
  };
  const filesReady = async (cutoff: number) => {
    const { draftFilesReady } = await import('./composerDraftPaste');
    return draftFilesReady(key, cutoff, readKey);
  };

  return {
    input: draft.text,
    setInput,
    pastedTexts: draft.pastedTexts,
    addPastedTexts,
    updatePastedText,
    removePastedText,
    replacePastedTexts,
    clearSentPastedTexts,
    revision: () => stagingEntry(key).revision,
    intakeSequence: () => stagingEntry(key).nextSequence,
    takeIntakeSeq: () => reserveSequence(key),
    attachedFiles: draft.attachedFiles.map((file) => file.path),
    attachedFileItems: draft.attachedFiles,
    attachPath,
    removeAttachedPath,
    replaceAttachedPaths,
    appendAttachedPaths,
    activeSkills: draft.activeSkills,
    setActiveSkills,
    visualizeSelected: draft.visualizeSelected,
    setVisualizeSelected,
    resetSubmittedDraft,
    clearAndDiscardAttachments,
    imageAttachments: {
      images: draft.images,
      addBlob: (blob: Blob, sequence?: number) => {
        stageBlob('image', blob, undefined, sequence);
      },
      remove: (id: string) => {
        removeOwned(true, id);
      },
      applyCrop,
      whenReady: imagesReady,
      clearReady,
    },
    fileAttachments: {
      files: draft.pastedFiles,
      addBlob: (file: File, sequence?: number) => {
        stageBlob('file', file, file, sequence);
      },
      remove: (id: string) => {
        removeOwned(false, id);
      },
      whenReady: filesReady,
      clearReady,
    },
  };
}
