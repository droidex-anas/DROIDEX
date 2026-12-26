import { useState, type ReactElement, type ReactNode } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import type { ComposerDraftPastedText } from '../../../features/composer-drafts/composerDrafts';
import { ARTIFACT_KIND_META } from '../../../features/library/libraryFormat';
import type { ParsedLibraryArtifactRef } from '../../../features/library/libraryArtifactTags';
import { useLibraryObjectUrl } from '../../../features/library/useLibrary';
import { useCanvasCover } from '../../../features/canvas/canvasCovers';
import { toast } from '../../../lib/toast';
import { SPRING, TRANSITION } from '../../../lib/motion';
import { isImagePath, partitionImagePaths } from '../../../lib/localImage';
import { AttachmentCard } from '../../composer/AttachmentCard';
import { FileCard } from '../../composer/FileCard';
import { PastedTextChip } from '../../composer/PastedTextChip';
import { ImageAttachmentChip } from '../../media/ImageAttachmentChip';
import { ImageStrip } from '../../media/ImageStrip';
import { TranscriptImage } from '../../media/TranscriptImage';
import { whyNot } from './act';
import { read } from './botUi';
import { openFromLibrary } from './openFromLibrary';
import { removeFile, removeFromLibrary, removePaste, unpackPaste, type Said } from './draft';
import type { readMessage } from './thread';

/** What goes with your next message, above the words. */
export function DraftFiles({
  draftId,
  pasted,
  files,
  library,
  onOpenPaste,
}: { draftId: string; onOpenPaste?: (paste: ComposerDraftPastedText) => void } & Omit<
  Said,
  'text'
>) {
  if (pasted.length + files.length + library.length === 0) return null;
  return (
    <div className="flex max-h-64 flex-wrap gap-3 overflow-y-auto p-2.5">
      <AnimatePresence initial={false}>
        {pasted.map((paste) => (
          <Added key={paste.id}>
            <PastedTextChip
              text={paste.text}
              onOpen={
                onOpenPaste &&
                (() => {
                  onOpenPaste(paste);
                })
              }
              onMoveToPrompt={() => {
                unpackPaste(draftId, paste);
              }}
              onRemove={() => {
                removePaste(draftId, paste.id);
              }}
            />
          </Added>
        ))}
        {library.map(({ artifact }) => (
          <Added key={artifact.id}>
            <LibraryCard
              item={{
                id: artifact.id,
                kind: artifact.kind,
                title: artifact.title,
                canvasId: artifact.designLink?.canvasId,
              }}
              onRemove={() => {
                removeFromLibrary(draftId, artifact.id);
              }}
            />
          </Added>
        ))}
        {files.map((path) => {
          const Card = isImagePath(path) ? ImageAttachmentChip : FileCard;
          return (
            <Added key={path}>
              <Card
                path={path}
                onRemove={() => {
                  removeFile(draftId, path);
                }}
              />
            </Added>
          );
        })}
      </AnimatePresence>
    </div>
  );
}

function Added({ children }: { children: ReactNode }) {
  return (
    <motion.div
      layout
      initial={{ opacity: 0, scale: 0.9 }}
      animate={{ opacity: 1, scale: 1 }}
      exit={{ opacity: 0, scale: 0.9, transition: TRANSITION.close }}
      transition={SPRING.press}
    >
      {children}
    </motion.div>
  );
}

/** Something from your library, as it looks before and after you send it. */
function LibraryCard({
  item: { id, kind, title, canvasId },
  onRemove,
}: {
  item: Pick<ParsedLibraryArtifactRef, 'id' | 'kind' | 'title' | 'canvasId'>;
  onRemove?: () => void;
}) {
  const objectUrl = useLibraryObjectUrl();
  const { icon: Icon } = ARTIFACT_KIND_META[kind];
  const icon = <Icon className="size-icon-md text-muted" aria-hidden="true" />;
  let preview = icon;
  if (canvasId) preview = <CanvasCover canvasId={canvasId} fallback={icon} />;
  else if (kind === 'image') preview = <Picture src={objectUrl(id)} fallback={icon} />;
  return (
    <AttachmentCard
      name={title}
      icon={Icon}
      title={`Open ${title}`}
      removeTitle={`Remove ${title}`}
      onOpen={() => {
        openFromLibrary(id).catch((error: unknown) => {
          toast.error(whyNot(error));
        });
      }}
      onRemove={onRemove}
      preview={preview}
    />
  );
}

function CanvasCover({ canvasId, fallback }: { canvasId: string; fallback: ReactElement }) {
  return <Picture src={useCanvasCover(canvasId) ?? null} fallback={fallback} />;
}

function Picture({ src, fallback }: { src: string | null; fallback: ReactElement }) {
  const [broken, setBroken] = useState<string | null>(null);
  if (!src || src === broken) return fallback;
  return (
    <img
      src={src}
      alt=""
      loading="lazy"
      draggable={false}
      className="size-full object-cover object-top"
      onError={() => {
        setBroken(src);
      }}
    />
  );
}

/** What you sent along: one picture in full, several side by side, any other file as its card. */
export function SentFiles({
  pasted,
  files: paths,
  library,
}: Pick<ReturnType<typeof readMessage>, 'pasted' | 'files' | 'library'>) {
  const { images, files } = partitionImagePaths(paths);
  return (
    <>
      {images.length === 1 && <TranscriptImage reference={images[0]} />}
      {images.length > 1 && <ImageStrip images={images} className="max-w-full py-1" />}
      {pasted.length + files.length + library.length > 0 && (
        <div className="flex flex-wrap justify-end gap-2 py-1">
          {pasted.map((text, index) => (
            <PastedTextChip
              key={index}
              text={text}
              onOpen={() => {
                read({ text });
              }}
            />
          ))}
          {library.map((item) => (
            <LibraryCard key={item.id} item={item} />
          ))}
          {files.map((path) => (
            <FileCard key={path} path={path} />
          ))}
        </div>
      )}
    </>
  );
}
