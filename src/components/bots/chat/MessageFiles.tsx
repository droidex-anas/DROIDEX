import { AnimatePresence, motion } from 'framer-motion';
import { SPRING, TRANSITION } from '../../../lib/motion';
import { isImagePath, partitionImagePaths } from '../../../lib/localImage';
import { FileCard } from '../../composer/FileCard';
import { ImageAttachmentChip } from '../../media/ImageAttachmentChip';
import { ImageStrip } from '../../media/ImageStrip';
import { TranscriptImage } from '../../media/TranscriptImage';

/** What goes with your next message, above the words. */
export function DraftFiles({
  files,
  onRemove,
}: {
  files: readonly string[];
  onRemove: (path: string) => void;
}) {
  if (files.length === 0) return null;
  return (
    <div className="flex max-h-64 flex-wrap gap-3 overflow-y-auto p-2.5">
      <AnimatePresence initial={false}>
        {files.map((path) => {
          const remove = () => {
            onRemove(path);
          };
          return (
            <motion.div
              key={path}
              layout
              initial={{ opacity: 0, scale: 0.9 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.9, transition: TRANSITION.close }}
              transition={SPRING.press}
            >
              {isImagePath(path) ? (
                <ImageAttachmentChip path={path} onRemove={remove} />
              ) : (
                <FileCard path={path} onRemove={remove} />
              )}
            </motion.div>
          );
        })}
      </AnimatePresence>
    </div>
  );
}

/** What you sent along: one picture in full, several side by side, any other file as its card. */
export function SentFiles({ files: paths }: { files: readonly string[] }) {
  const { images, files } = partitionImagePaths(paths);
  return (
    <>
      {images.length === 1 && <TranscriptImage reference={images[0]} />}
      {images.length > 1 && <ImageStrip images={images} className="max-w-full py-1" />}
      {files.length > 0 && (
        <div className="flex flex-wrap justify-end gap-2 py-1">
          {files.map((path) => (
            <FileCard key={path} path={path} />
          ))}
        </div>
      )}
    </>
  );
}
