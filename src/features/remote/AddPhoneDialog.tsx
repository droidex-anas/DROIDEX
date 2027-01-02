import { useState } from 'react';
import type { RemoteState } from '../../../packages/remote/src/desktop';
import { CopyButton, QrTile } from '../../components/RemotePairing';
import { Button } from '../../components/ui/Button';
import { PictureDialog, PictureWords } from '../connections/PictureDialog';
import { PhonePicture } from './PhonePicture';
import { useRemoteQr } from './useRemoteQr';

const devicesIn = ({ devices, temporaryDevices }: RemoteState) => [...devices, ...temporaryDevices];

/**
 * The code a phone scans, and its link for any other browser. The link carries this
 * computer's key fingerprint, so it pairs a new device and reopens a paired one alike.
 */
export function AddPhoneDialog({
  state,
  url,
  onClose,
}: {
  state: RemoteState;
  url: string;
  onClose: () => void;
}) {
  const [error, setError] = useState('');
  const [known] = useState(() => devicesIn(state).map(({ id }) => id));
  const qr = useRemoteQr(url, setError);
  const added = devicesIn(state).find(({ id }) => !known.includes(id));
  if (added)
    return (
      <PictureDialog picture={<PhonePicture stage="linked" />} step="linked" onClose={onClose}>
        <PictureWords title={`${added.name} is linked`}>All your chats are on it now.</PictureWords>
        <Button variant="primary" autoFocus className="mt-6 w-48" onClick={onClose}>
          Done
        </Button>
      </PictureDialog>
    );
  return (
    <PictureDialog
      picture={<PhonePicture stage={state.pending.length > 0 ? 'asking' : 'waiting'} />}
      step="scan"
      onClose={onClose}
    >
      <PictureWords title="Add a phone">
        Scan this with its camera, then type your authenticator code there.
      </PictureWords>
      <div className="mb-4 mt-6">
        <QrTile image={qr} alt="QR code of your Remote link" />
      </div>
      <CopyButton value={url} label="Copy link" showLabel onError={setError} />
      {error && (
        <p role="alert" className="mt-3 text-caption text-danger">
          {error}
        </p>
      )}
    </PictureDialog>
  );
}
