import { lazy, Suspense } from 'react';
import type { DesignReference } from '@droidex/protocol';
import type {
  ComposerDraftImage,
  ComposerDraftPastedFile,
  ComposerDraftPastedText,
} from '../../features/composer-drafts/composerDrafts';
import { pictureName } from '../../lib/fileKind';
import { imageSrc, imageThumbSrc } from '../../lib/localImage';
import type { StagedLibraryArtifact } from '../../features/library/stagedLibraryArtifacts';
import { CanvasImageChip } from './CanvasImageChip';
import { ImageChip } from './ImageChip';
import { FileCard } from './FileCard';
import { ChipRow } from './ChipRow';
import { PastedTextChip } from './PastedTextChip';
import type { CanvasImageReference } from './useCanvasImageReferences';
import { named } from '../../lib/lazyNamed';

const DesignMarkChip = lazy(named(() => import('./DesignMarkChip'), 'DesignMarkChip'));
const StagedLibraryChips = lazy(() => import('./StagedLibraryChips'));

interface ComposerAttachmentsProps {
  draftKey: string;
  pastedTexts: readonly ComposerDraftPastedText[];
  onChangePastedText: (id: string, text: string) => void;
  onRemovePastedText: (id: string) => void;
  onMovePastedText: (pasted: ComposerDraftPastedText) => void;
  libraryArtifacts: readonly StagedLibraryArtifact[];
  designMarks: readonly DesignReference[];
  images: readonly ComposerDraftImage[];
  files: readonly ComposerDraftPastedFile[];
  attachedImagePaths: readonly string[];
  attachedDocumentPaths: readonly string[];
  workspaceRoot?: string | null;
  canvasReferenceOf: (sequence: number) => CanvasImageReference | undefined;
  onInsertMark: (mark: DesignReference) => void;
  onRemoveMark: (mark: DesignReference) => void;
  onOpenImage: (image: ComposerDraftImage) => void;
  onRemoveImage: (image: ComposerDraftImage) => void;
  onRemoveFile: (id: string) => void;
  onOpenPath: (path: string) => void;
  onRemovePath: (path: string) => void;
}

export function ComposerAttachments({
  draftKey,
  pastedTexts,
  onChangePastedText,
  onRemovePastedText,
  onMovePastedText,
  libraryArtifacts,
  designMarks,
  images,
  files,
  attachedImagePaths,
  attachedDocumentPaths,
  workspaceRoot,
  canvasReferenceOf,
  onInsertMark,
  onRemoveMark,
  onOpenImage,
  onRemoveImage,
  onRemoveFile,
  onOpenPath,
  onRemovePath,
}: ComposerAttachmentsProps) {
  const tileCount =
    libraryArtifacts.length +
    designMarks.length +
    images.length +
    files.length +
    attachedImagePaths.length +
    attachedDocumentPaths.length;
  const pastes = pastedTexts.filter((pasted) => !pasted.quoted);
  return (
    <div className="flex flex-col pt-1" key={draftKey}>
      {tileCount > 0 && (
        <ChipRow count={tileCount}>
          {libraryArtifacts.length > 0 && (
            <Suspense fallback={null}>
              <StagedLibraryChips draftKey={draftKey} items={libraryArtifacts} />
            </Suspense>
          )}
          {designMarks.map((mark) => (
            <Suspense key={mark.id} fallback={null}>
              <DesignMarkChip
                mark={mark}
                onInsert={() => {
                  onInsertMark(mark);
                }}
                onRemove={() => {
                  onRemoveMark(mark);
                }}
              />
            </Suspense>
          ))}
          {images.map((image) => {
            const reference = canvasReferenceOf(image.sequence);
            const src =
              imageThumbSrc(image.path, 512, workspaceRoot) ??
              imageSrc(image.path, workspaceRoot) ??
              '';
            const open = () => {
              onOpenImage(image);
            };
            const remove = () => {
              onRemoveImage(image);
            };
            return reference ? (
              <CanvasImageChip
                key={image.id}
                src={src}
                path={image.path}
                reference={reference}
                onOpen={open}
                onRemove={remove}
              />
            ) : (
              <ImageChip
                key={image.id}
                src={src}
                name={pictureName(image.path)}
                onOpen={open}
                onRemove={remove}
              />
            );
          })}
          {files.map((file) => (
            <FileCard
              key={file.id}
              path={file.path}
              name={file.name}
              onRemove={() => {
                onRemoveFile(file.id);
              }}
            />
          ))}
          {attachedImagePaths.map((path) => {
            const src = imageThumbSrc(path, 512, workspaceRoot) ?? imageSrc(path, workspaceRoot);
            const remove = () => {
              onRemovePath(path);
            };
            return src === null ? (
              <FileCard key={path} path={path} onRemove={remove} />
            ) : (
              <ImageChip
                key={path}
                src={src}
                name={pictureName(path)}
                onOpen={() => {
                  onOpenPath(path);
                }}
                onRemove={remove}
              />
            );
          })}
          {attachedDocumentPaths.map((path) => (
            <FileCard
              key={path}
              path={path}
              workspaceRoot={workspaceRoot}
              onRemove={() => {
                onRemovePath(path);
              }}
            />
          ))}
        </ChipRow>
      )}
      {pastes.length > 0 && (
        <ChipRow count={pastes.length}>
          {pastes.map((pasted) => (
            <PastedTextChip
              key={pasted.id}
              text={pasted.text}
              onChange={(text) => {
                onChangePastedText(pasted.id, text);
              }}
              onMoveToPrompt={() => {
                onMovePastedText(pasted);
              }}
              onRemove={() => {
                onRemovePastedText(pasted.id);
              }}
            />
          ))}
        </ChipRow>
      )}
    </div>
  );
}
