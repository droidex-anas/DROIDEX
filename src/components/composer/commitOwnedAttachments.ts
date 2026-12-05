import { desktopApi } from '../../lib/desktop';
import { toast } from '../../lib/toast';

/** Pins owned pasted objects at the point a transcript, queue entry, or provider send takes ownership. */
export async function commitOwnedAttachments(paths: string[]): Promise<boolean> {
  if (paths.length === 0) return true;
  const api = desktopApi();
  if (!api?.commitAttachments) return true;
  try {
    await api.commitAttachments(paths);
    return true;
  } catch (error) {
    // A newer browser can talk to an older laptop that does not know this
    // method yet; sending must keep working there, without durable pinning.
    if (error instanceof Error && error.message.includes('Update DROIDEX on your laptop')) {
      return true;
    }
    toast.error('Could not keep the attachments for this prompt. Try sending it again.');
    return false;
  }
}
