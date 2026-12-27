import type { ReactNode } from 'react';
import { DesignCanvasFilled } from '@droidex/icons';
import { AttachmentCard } from '../../components/composer/AttachmentCard';
import { DesignCover } from './LibraryCardPreview';

const NAMES_SHOWN = 5;

/** Several designs of one canvas on a prompt, on the one card of their canvas. */
export function CanvasCard({
  canvasId,
  name = 'Canvas',
  designs,
  problem,
  status,
  onOpen,
  onRemove,
}: {
  canvasId: string;
  name?: string;
  /** The names of its designs on the prompt. */
  designs: readonly string[];
  /** Why it cannot be sent, in place of the names. */
  problem?: string;
  status?: ReactNode;
  onOpen: () => void;
  onRemove?: () => void;
}) {
  const more = designs.length - NAMES_SHOWN;
  const names =
    designs.slice(0, NAMES_SHOWN).join(', ') + (more > 0 ? ` and ${String(more)} more` : '');
  return (
    <AttachmentCard
      name={name}
      icon={DesignCanvasFilled}
      count={designs.length}
      title={problem ?? `${name}, ${String(designs.length)} designs: ${names}`}
      removeTitle={`Remove ${name}`}
      preview={<DesignCover canvasId={canvasId} />}
      status={status}
      onOpen={onOpen}
      onRemove={onRemove}
    />
  );
}
