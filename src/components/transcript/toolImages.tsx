import { createContext, useContext, type ReactNode } from 'react';
import type { TranscriptEvent } from '@droidex/protocol';
import { agentScreenOf } from '../../lib/agentScreen';
import { isDurableAttachmentPath } from '../../lib/fileKind';
import { fileImageReference, isImageFilePath } from '../../lib/localImage';
import { resolveFilePath } from '../../lib/pathDisplay';
import { describeToolCall, isListingTool, toolMeta } from '../../lib/tools';
import { toolCallIndexKey } from '../../lib/transcriptIngestion';
import { ImageStrip } from '../media/ImageStrip';
import { useProseWorkspaceRoot } from './ProseFileLink';

/**
 * Whether a call's pictures wait inside its row until the reader opens it. The
 * chat's card already shows the app an agent works in, on the Mac or in the simulator.
 */
export function keepsPicturesInRow(call: TranscriptEvent): boolean {
  const screen = agentScreenOf(call);
  return screen === 'computer' || screen === 'simulator';
}

/**
 * The pictures a run of tool events showed the agent, each once: the copies a
 * result carried, or the image file a read opened when its result carried
 * none. Only a read of a named file that finished without error counts, so a
 * failed or pending read, or a lookup whose query merely ends in ".png", never
 * puts a file on screen. Pictures kept in their call's row are left out.
 */
export function toolEventImages(events: readonly TranscriptEvent[]): string[] {
  // As the feed pairs them: a result answers the latest call with its id from
  // the same source.
  const latestCall = new Map<string, TranscriptEvent>();
  const images = events.flatMap((event) => {
    const key = event.toolUseId && toolCallIndexKey(event.sourceSessionId, event.toolUseId);
    if (event.kind === 'tool_call' && key) latestCall.set(key, event);
    if (event.kind !== 'tool_result') return [];
    const call = key ? latestCall.get(key) : undefined;
    if (call && keepsPicturesInRow(call)) return [];
    const path = readPath(call);
    // A picture the user attached is already in their message; showing it
    // again under the fold reads as if the agent made it.
    if (path && isDurableAttachmentPath(path)) return [];
    if (event.images?.length) return event.images;
    if (event.isError || event.interrupted) return [];
    return path && isImageFilePath(path) ? [path] : [];
  });
  return [...new Set(images)];
}

// The file a call read, when it is a read of one named file.
function readPath(call: TranscriptEvent | undefined): string | undefined {
  if (!call || isListingTool(call.toolName)) return undefined;
  if (toolMeta(call.toolName, call.toolArgs).cat !== 'read') return undefined;
  const { object, objectKind } = describeToolCall(call.toolName, call.toolArgs);
  return objectKind === 'path' ? object : undefined;
}

// Whether a run's pictures show where this sits: false under a fold header
// that already shows them.
const ImagesShown = createContext(true);

/**
 * A fold over tool rows. Its pictures stay under its header, open or closed,
 * so toggling the fold never moves them (a strip hopping into the opening rows
 * jumps the feed and reloads every tile). Rows it `owns` render no tiles of
 * their own; an outer fold that shows pictures owns everything inside it.
 */
export function ImageFold({
  images = [],
  owns = true,
  children,
}: {
  images?: string[];
  owns?: boolean;
  children: ReactNode;
}) {
  const shown = useContext(ImagesShown);
  return (
    <>
      <RunImages images={images} className="pt-1.5" />
      <ImagesShown.Provider value={shown && !owns}>{children}</ImagesShown.Provider>
    </>
  );
}

/** A run's pictures as one strip, unless a fold header above already shows them. */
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
