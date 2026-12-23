import type { LibraryAttachmentRef } from '@droidex/protocol';
import type { LibraryService, ResolvedTurnAttachment } from './LibraryService.js';

/** The exact files a prompt carries, or one message saying why it cannot be sent. */
export function resolveTurnAttachments(
  library: LibraryService | undefined,
  refs: readonly LibraryAttachmentRef[] | undefined,
): { ok: true; attachments?: ResolvedTurnAttachment[] } | { ok: false; message: string } {
  if (!refs?.length) return { ok: true };
  if (!library || library.closed) {
    return {
      ok: false,
      message: 'Library storage is unavailable; could not attach selected Library files.',
    };
  }
  const { resolved, missing } = library.resolveAttachmentsForTurn(refs);
  if (missing.length === 0) return { ok: true, attachments: resolved };
  const reasons = missing.map((entry) => entry.message).join(' ');
  return {
    ok: false,
    message:
      missing.length === 1
        ? reasons
        : `${String(missing.length)} attached Library files could not be found: ${reasons}`,
  };
}
