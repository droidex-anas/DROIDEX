import { toast } from './toast';

// Where the Factory web app renders a synced session. Deep links only resolve
// for sessions that cloud sync has uploaded (signed-in, non-airgap).
const sessionWebLink = (providerSessionId: string) =>
  `https://app.factory.ai/sessions/${providerSessionId}`;

export function copySessionLink(providerSessionId: string): void {
  copyText(sessionWebLink(providerSessionId), 'Session link copied.');
}

export function copyText(text: string, message: string): void {
  // The Electron renderer always exposes the clipboard API; a rejected write
  // (e.g. window unfocused) surfaces as an error toast.
  void navigator.clipboard
    .writeText(text)
    .then(() => toast.success(message))
    .catch(() => toast.error('Could not copy to the clipboard.'));
}
