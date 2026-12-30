// What you are writing to the bot and the files that go with it, in its chat and
// about each job. It waits here while you are elsewhere in the app.

import { useCallback, useSyncExternalStore } from 'react';
import type { ArtifactRecord } from '@droidex/protocol';
import type { ComposerDraftPastedText } from '../../../features/composer-drafts/composerDrafts';
import { readLibraryArtifact } from '../../../features/library/libraryClient';
import { useStoreSelector } from '../../../hooks/useStore';
import { discardAttachment, pathForFile, saveAttachment, saveImage } from '../../../lib/desktop';
import { isDurableAttachmentPath } from '../../../lib/fileKind';
import { blobToDataUrl, processImage } from '../../../lib/imageFiles';
import { isDrawableImage, type ImagePasteQuality } from '../../../lib/images';
import { toast } from '../../../lib/toast';

export interface LibraryItem {
  artifact: ArtifactRecord;
  /** Its content on this computer; a design made on a canvas may have none. */
  path?: string;
}

/** What one message says and brings along. */
export interface Said {
  text: string;
  /** Long texts you pasted, kept out of the field. */
  pasted: readonly ComposerDraftPastedText[];
  /** Their paths, in the order you added them. */
  files: readonly string[];
  library: readonly LibraryItem[];
}

/** Nothing in it to send. */
export const isBlank = ({ text, pasted, files, library }: Said) =>
  !text.trim() && pasted.length + files.length + library.length === 0;

interface Draft extends Said {
  /** How many are still being saved, which sending waits for. */
  saving: number;
  /** Goes up each time the app starts a text for you, which takes you to the field. */
  started: number;
}

/** The chat's own draft; a job's goes by the job's id. */
export const CHAT_DRAFT = 'chat';

const EMPTY: Draft = { text: '', pasted: [], files: [], library: [], saving: 0, started: 0 };
const drafts = new Map<string, Draft>();
const listeners = new Set<() => void>();

function readDraft(id: string): Draft {
  return drafts.get(id) ?? EMPTY;
}

function setDraft(id: string, change: Partial<Draft>): void {
  drafts.set(id, { ...readDraft(id), ...change });
  listeners.forEach((listener) => {
    listener();
  });
}

export function editDraft(id: string, change: Partial<Draft>): void {
  setDraft(id, change);
  share(id);
}

// The app's window and the bot's panel write the same drafts, and a window that
// opens asks the other for what is already written. No window, no channel: in a
// test it would keep the process alive.
type Shared = { id: string; said: Said; isAnswer: boolean } | 'ask';
const windows = typeof window === 'undefined' ? null : new BroadcastChannel('droidex-bot-drafts');

function share(id: string, isAnswer = false): void {
  const { text, pasted, files, library } = readDraft(id);
  const said = { text, pasted, files, library };
  windows?.postMessage({ id, said, isAnswer } satisfies Shared);
}

if (windows) {
  windows.onmessage = ({ data }: MessageEvent<Shared>) => {
    if (data === 'ask') for (const id of drafts.keys()) share(id, true);
    // What you wrote here since it asked is newer than the answer.
    else if (!data.isAnswer || !drafts.has(data.id)) setDraft(data.id, data.said);
  };
  windows.postMessage('ask' satisfies Shared);
}

/** Puts back what didn't go, before anything you wrote since. */
export function restoreDraft(id: string, { text, pasted, files, library }: Said): void {
  const next = readDraft(id);
  const added = new Set(next.library.map(({ artifact }) => artifact.id));
  editDraft(id, {
    text: [text, next.text].filter(Boolean).join('\n'),
    pasted: [...pasted, ...next.pasted],
    files: [...new Set([...files, ...next.files])],
    library: [...library.filter(({ artifact }) => !added.has(artifact.id)), ...next.library],
  });
}

/** Puts a paste among your words, to change it there. */
export function unpackPaste(id: string, { id: pasteId, text }: ComposerDraftPastedText): void {
  removePaste(id, pasteId);
  appendToDraft(id, text);
}

/** Starts a text for you to finish, after what you already wrote. */
export function appendToDraft(id: string, text: string): void {
  const { text: written, started } = readDraft(id);
  const before = written.trimEnd();
  editDraft(id, { text: before ? `${before}\n${text}` : text, started: started + 1 });
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useDraft(id: string): Draft {
  return useSyncExternalStore(subscribe, () => readDraft(id));
}

export function addPaste(id: string, pasted: string): void {
  const text = pasted.replace(/\r\n?/g, '\n');
  editDraft(id, { pasted: [...readDraft(id).pasted, { id: crypto.randomUUID(), text }] });
}

export function removePaste(id: string, pasteId: string): void {
  editDraft(id, { pasted: readDraft(id).pasted.filter((paste) => paste.id !== pasteId) });
}

export function addPaths(id: string, paths: readonly string[]): void {
  editDraft(id, { files: [...new Set([...readDraft(id).files, ...paths])] });
}

export function removeFile(id: string, path: string): void {
  editDraft(id, { files: readDraft(id).files.filter((file) => file !== path) });
  if (isDurableAttachmentPath(path)) void discardAttachment(path);
}

export async function addFromLibrary(id: string, artifactId: string): Promise<void> {
  editDraft(id, { saving: readDraft(id).saving + 1 });
  try {
    const { artifact, objectPath } = await readLibraryArtifact(artifactId);
    removeFromLibrary(id, artifactId);
    editDraft(id, { library: [...readDraft(id).library, { artifact, path: objectPath }] });
  } catch {
    toast.error('Could not add that from your library.');
  } finally {
    editDraft(id, { saving: readDraft(id).saving - 1 });
  }
}

export function removeFromLibrary(id: string, artifactId: string): void {
  const { library } = readDraft(id);
  editDraft(id, { library: library.filter(({ artifact }) => artifact.id !== artifactId) });
}

/** A picture is copied, as a screenshot's own file may not last; another file stays where it is. */
async function keep(file: File, quality: ImagePasteQuality): Promise<string> {
  if (isDrawableImage(file))
    return saveImage(await processImage(await blobToDataUrl(file), quality));
  return pathForFile(file) || saveAttachment(file.name, await blobToDataUrl(file));
}

async function addFiles(id: string, files: File[], quality: ImagePasteQuality): Promise<void> {
  editDraft(id, { saving: readDraft(id).saving + files.length });
  const kept = await Promise.allSettled(files.map((file) => keep(file, quality)));
  const paths = kept.flatMap((one) => (one.status === 'fulfilled' ? [one.value] : []));
  editDraft(id, { saving: readDraft(id).saving - files.length });
  addPaths(id, paths);
  if (paths.length < files.length)
    toast.error(files.length === 1 ? 'Could not add that file.' : 'Could not add all of those.');
}

/** Adds what you paste or drop. */
export function useAddFiles(id: string): (files: File[]) => void {
  const quality = useStoreSelector((state) => state.imagePasteQuality);
  return useCallback(
    (files) => {
      void addFiles(id, files, quality);
    },
    [id, quality],
  );
}
