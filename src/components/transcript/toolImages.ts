import type { TranscriptEvent } from '@droidex/protocol';
import { isImagePath } from '../../lib/localImage';
import { toolMeta } from '../../lib/tools';

/**
 * The pictures a run of tool events showed the agent, each once: the copies a
 * result carried, or the image file a read opened when its result carried
 * none. Only a call that finished without error counts, so a failed or
 * pending read never puts a file on screen. Every surface that shows a run's
 * pictures, folded or open, reads them here, so none can lose one.
 */
export function toolEventImages(events: readonly TranscriptEvent[]): string[] {
  const calls = new Map(
    events.flatMap((event) =>
      event.kind === 'tool_call' && event.toolUseId ? [[event.toolUseId, event] as const] : [],
    ),
  );
  const images = events.flatMap((event) => {
    if (event.kind !== 'tool_result') return [];
    if (event.images?.length) return event.images;
    if (event.isError || event.interrupted || !event.toolUseId) return [];
    const call = calls.get(event.toolUseId);
    if (!call) return [];
    const { cat, detail } = toolMeta(call.toolName, call.toolArgs);
    return cat === 'read' && isImagePath(detail) ? [detail] : [];
  });
  return [...new Set(images)];
}
