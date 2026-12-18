import { createContext, useContext, type ReactNode } from 'react';
import type { TranscriptEvent } from '@droidex/protocol';
import { fileImageReference, isImageFilePath } from '../../lib/localImage';
import { resolveFilePath } from '../../lib/pathDisplay';
import { describeToolCall, isListingTool, toolMeta } from '../../lib/tools';
import { toolCallIndexKey } from '../../lib/transcriptIngestion';
import { ImageStrip } from '../media/ImageStrip';
import { useProseWorkspaceRoot } from './ProseFileLink';

/**
 * The pictures a run of tool events showed the agent, each once: the copies a
 * result carried, or the image file a read opened when its result carried
 * none. Only a read of a named file that finished without error counts, so a
 * failed or pending read, or a lookup whose query merely ends in ".png", never
 * puts a file on screen.
 */
export function toolEventImages(events: readonly TranscriptEvent[]): string[] {
  // As the feed pairs them: a result answers the latest call with its id from
  // the same source.
  const latestCall = new Map<string, TranscriptEvent>();
  const images = events.flatMap((event) => {
    const key = event.toolUseId && toolCallIndexKey(event.sourceSessionId, event.toolUseId);
    if (event.kind === 'tool_call' && key) latestCall.set(key, event);
    if (event.kind !== 'tool_result') return [];
    if (event.images?.length) return event.images;
    if (event.isError || event.interrupted || !key) return [];
    const call = latestCall.get(key);
    if (!call || isListingTool(call.toolName)) return [];
    if (toolMeta(call.toolName, call.toolArgs).cat !== 'read') return [];
    const { object, objectKind } = describeToolCall(call.toolName, call.toolArgs);
    return objectKind === 'path' && isImageFilePath(object) ? [object] : [];
  });
  return [...new Set(images)];
}

// Whether a run's pictures show where this sits: false inside a closed fold,
// whose header already shows them.
const ImagesShown = createContext(true);

/**
 * A fold over tool rows. A run's pictures show in exactly one place: under the
 * header of the outermost closed fold, or, with every fold above it open, under
 * the row that produced them. Rows a closed fold keeps mounted render no tiles.
 * Place it after the fold's header (closed, it draws `images` there) and
 * outside any Expand, which keeps its last open children while closed.
 */
export function ImageFold({
  open,
  images = [],
  children,
}: {
  open: boolean;
  images?: string[];
  children: ReactNode;
}) {
  const shown = useContext(ImagesShown);
  return (
    <>
      {!open && <RunImages images={images} className="pt-1.5" />}
      <ImagesShown.Provider value={shown && open}>{children}</ImagesShown.Provider>
    </>
  );
}

/** A run's pictures as one strip, unless a closed fold above already shows them. */
export function RunImages({ images, className }: { images: string[]; className?: string }) {
  const shown = useContext(ImagesShown);
  const root = useProseWorkspaceRoot();
  if (!shown || images.length === 0) return null;
  // A read names its file relative to the folder the agent ran in.
  return (
    <ImageStrip
      images={images.map((image) => fileImageReference(resolveFilePath(image, root)))}
      className={className}
    />
  );
}
