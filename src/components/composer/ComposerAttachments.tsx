import type { DesignReference } from '@droidex/protocol';
import type {
  ComposerDraftImage,
  ComposerDraftPastedFile,
} from '../../features/composer-drafts/composerDrafts';
import { imageSrc, imageThumbSrc } from '../../lib/localImage';
import type { StagedLibraryArtifact } from '../../features/library/stagedLibraryArtifacts';
import { DesignMarkChip } from './DesignMarkChip';
import { CanvasImageChip } from './CanvasImageChip';
import { ImageChip } from './ImageChip';
import { FileCard } from './FileCard';
import { LibraryArtifactChip } from './LibraryArtifactChip';
import type { CanvasImageReference } from './useCanvasImageReferences';

interface ComposerAttachmentsProps {
  libraryArtifacts?: readonly StagedLibraryArtifact[];
  onOpenLibraryArtifact?: (item: StagedLibraryArtifact) => void;
  onRemoveLibraryArtifact?: (artifactId: string) => void;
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

function basename(path: string): string {
  const i = path.lastIndexOf('/');
  return i >= 0 ? path.slice(i + 1) : path;
}

export function ComposerAttachments({
  libraryArtifacts = [],
  onOpenLibraryArtifact,
  onRemoveLibraryArtifact,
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
  return (
    <div className="flex flex-wrap items-center gap-2 px-3 pt-3">
      {libraryArtifacts.map((item) => (
        <LibraryArtifactChip
          key={item.artifact.id}
          item={item}
          onOpen={() => {
            onOpenLibraryArtifact?.(item);
          }}
          onRemove={() => {
            onRemoveLibraryArtifact?.(item.artifact.id);
          }}
        />
      ))}
      {designMarks.map((mark) => (
        <DesignMarkChip
          key={mark.id}
          mark={mark}
          onInsert={() => {
            onInsertMark(mark);
          }}
          onRemove={() => {
            onRemoveMark(mark);
          }}
        />
      ))}
      {images.map((image) => {
        const reference = canvasReferenceOf(image.sequence);
        const src =
          imageThumbSrc(image.path, 128, workspaceRoot) ??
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
            reference={reference}
            onOpen={open}
            onRemove={remove}
          />
        ) : (
          <ImageChip
            key={image.id}
            src={src}
            label={basename(image.path)}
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
        const src = imageThumbSrc(path, 128, workspaceRoot) ?? imageSrc(path, workspaceRoot);
        const remove = () => {
          onRemovePath(path);
        };
        return src === null ? (
          <FileCard key={path} path={path} onRemove={remove} />
        ) : (
          <ImageChip
            key={path}
            src={src}
            label={basename(path)}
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
    </div>
  );
}
