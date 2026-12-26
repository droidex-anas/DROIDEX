import { useEffect, useState } from 'react';

/** The QR image for a pairing link or an authenticator URI, made on the laptop. Empty until it arrives. */
export function useRemoteQr(value: string, setError: (message: string) => void): string {
  const [qr, setQr] = useState({ value: '', image: '' });
  useEffect(() => {
    if (!value) return;
    const api = window.droidex;
    if (!api) return;
    let active = true;
    void api
      .remoteQr(value)
      .then((image) => {
        if (active) setQr({ value, image });
      })
      .catch((cause: unknown) => {
        if (active)
          setError(cause instanceof Error ? cause.message : 'Could not create the pairing code.');
      });
    return () => {
      active = false;
    };
  }, [value, setError]);
  return qr.value === value ? qr.image : '';
}
