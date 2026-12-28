import { useEffect, useState } from 'react';
import { desktopApi } from '../../lib/desktop';
import { Notice } from '../ui/Notice';
import { safeBrowserUrl } from './browserUrlSafety';

/** Says why a passkey did nothing, for as long as the page that asked is open. */
export function PasskeyNote({
  browserSessionId,
  url,
}: {
  browserSessionId: string;
  /** The page's address now. */
  url: string;
}) {
  const [askedBy, setAskedBy] = useState<string | null>(null);
  useEffect(
    () =>
      desktopApi()?.onNativeBrowserPasskeyRefused((event) => {
        if (event.browserSessionId === browserSessionId)
          setAskedBy(safeBrowserUrl(event.url, window.location.origin));
      }),
    [browserSessionId],
  );
  if (askedBy !== url) return null;
  return (
    <Notice
      problem
      onDismiss={() => {
        setAskedBy(null);
      }}
    >
      Passkeys don’t work here yet. Choose another way to sign in.
    </Notice>
  );
}
