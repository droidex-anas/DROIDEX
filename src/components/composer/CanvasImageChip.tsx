import { attachmentDisplayName } from '../../lib/fileKind';
import { AttachmentCard } from './AttachmentCard';
import type { CanvasImageReference } from './useCanvasImageReferences';

const CAPTION: Record<Exclude<CanvasImageReference['status'], 'failed'>, string> = {
  importing: 'Adding to the canvas…',
  imported: 'Canvas reference',
};

// An image that is also a reference on the chat's canvas: an attachment card
// with the picture on top and a line saying whether the canvas has it. A failed
// import still goes as a plain attachment, so the card stays and says why.
export function CanvasImageChip({
  src,
  path,
  reference,
  onOpen,
  onRemove,
}: {
  src: string;
  path: string;
  reference: CanvasImageReference;
  onOpen: () => void;
  onRemove: () => void;
}) {
  const failed = reference.status === 'failed';
  return (
    <AttachmentCard
      name={reference.name}
      iconName={attachmentDisplayName(path)}
      title={`View ${reference.name}`}
      removeTitle="Remove image"
      onOpen={onOpen}
      onRemove={onRemove}
      preview={
        <img
          src={src}
          alt={reference.name}
          draggable={false}
          className="h-full w-full object-cover"
        />
      }
      status={
        <span
          role={failed ? 'alert' : 'status'}
          className={`line-clamp-2 text-caption leading-snug ${failed ? 'text-danger' : 'text-muted'}`}
        >
          {failed ? reference.message : CAPTION[reference.status]}
        </span>
      }
    />
  );
}
