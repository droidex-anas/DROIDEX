import { useEffect, useState } from 'react';
import { CircleCheckFilled, Copy } from '@droidex/icons';
import { Button } from '../../components/ui/Button';
import { Dialog, DialogActions, DialogBody, DialogTitle } from '../../components/ui/Dialog';
import { Input } from '../../components/ui/Field';
import { ipcErrorMessage } from '../../lib/ipcError';
import { downloadProfileCard, profileCardBlob } from './profileCard';
import type { PublicProfileSnapshot } from './profileShare';
import type { useProfilePublication } from './useProfilePublication';

const COPIED_MS = 1_600;

/** The share card as an image URL, drawn again whenever the snapshot changes. */
function useCardPreview(snapshot: PublicProfileSnapshot | null, photo: string | undefined) {
  const [preview, setPreview] = useState<string | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    setError('');
    if (!snapshot) return;
    let url: string | null = null;
    let active = true;
    profileCardBlob(snapshot, photo)
      .then((blob) => {
        if (!active) return;
        url = URL.createObjectURL(blob);
        setPreview(url);
      })
      .catch((cause: unknown) => {
        if (active) setError(ipcErrorMessage(cause));
      });
    return () => {
      active = false;
      setPreview(null);
      if (url) URL.revokeObjectURL(url);
    };
  }, [snapshot, photo]);
  return { preview, error };
}

function intro(published: boolean, publishHere: boolean): string {
  if (published) {
    return 'Anyone with the link can see this card and your activity. It stays current while DROIDEX runs.';
  }
  return publishHere
    ? 'Publish a page anyone with the link can open, or save the card as an image.'
    : 'Save the card as an image. To publish a page anyone with the link can open, use DROIDEX on your laptop.';
}

function privacyNote(photo: boolean): string {
  const page =
    'The page shows your name, username, token activity, chat count, streaks, and the agents and models you use.';
  return photo
    ? `${page} It never shows your photo, prompts, replies, files, paths or costs. Your photo is only on the image you save.`
    : `${page} It never shows prompts, replies, files, paths or costs.`;
}

function PublishAction({
  publication,
  remoteFirst,
  disabled,
  onPublish,
  onOpenRemote,
}: {
  publication: ReturnType<typeof useProfilePublication>;
  /** Publishing needs Remote, which is not set up yet. */
  remoteFirst: boolean;
  disabled: boolean;
  onPublish: () => void;
  onOpenRemote: () => void;
}) {
  if (remoteFirst) {
    return (
      <Button variant="primary" onClick={onOpenRemote}>
        Set up Remote
      </Button>
    );
  }
  return (
    <Button
      variant="primary"
      loading={publication.mutation === 'publish' || publication.mutation === 'update'}
      disabled={disabled}
      onClick={onPublish}
    >
      {publication.publication ? 'Update now' : 'Publish'}
    </Button>
  );
}

export function ProfileShareDialog({
  url,
  snapshot,
  photo,
  publishHere,
  publication,
  blocker,
  onOpenRemote,
  onClose,
}: {
  url: string;
  /** Today's numbers, or null until the history has been read. */
  snapshot: PublicProfileSnapshot | null;
  /** Drawn on the saved image only; the public page never shows it. */
  photo: string | undefined;
  /** False in a paired browser: publishing signs with the laptop's key. */
  publishHere: boolean;
  publication: ReturnType<typeof useProfilePublication>;
  /** Why the profile cannot be published now. `remote` is fixed in Remote settings. */
  blocker: { text: string; remote: boolean } | null;
  onOpenRemote: () => void;
  onClose: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const [saving, setSaving] = useState(false);
  const [actionError, setActionError] = useState('');
  const published = publication.publication !== null;
  const card = snapshot ?? publication.publication?.profile ?? null;
  const { preview, error: previewError } = useCardPreview(card, photo);
  const error = publication.error || actionError || previewError;

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => {
      setCopied(false);
    }, COPIED_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [copied]);

  const copyLink = () => {
    setActionError('');
    navigator.clipboard
      .writeText(url)
      .then(() => {
        setCopied(true);
      })
      .catch(() => {
        setActionError('The link could not be copied. Select it and copy it by hand.');
      });
  };
  const saveImage = async () => {
    if (!card) return;
    setSaving(true);
    setActionError('');
    try {
      await downloadProfileCard(card, photo);
    } catch (cause) {
      setActionError(ipcErrorMessage(cause));
    } finally {
      setSaving(false);
    }
  };
  const publish = () => {
    if (snapshot) void publication.publish(snapshot);
  };
  const canPublish = snapshot !== null && blocker === null && publication.mutation === null;

  return (
    <Dialog size="form" onClose={onClose}>
      <DialogTitle>{published ? 'Your profile is public' : 'Share your profile'}</DialogTitle>
      <DialogBody>
        <p className="text-pretty text-body text-muted">{intro(published, publishHere)}</p>
        <div className="profile-card-preview mt-4 overflow-hidden rounded-lg bg-elevated">
          {preview && <img src={preview} alt="Your profile card" className="size-full" />}
        </div>
        {published && (
          <div className="mt-4 flex gap-2">
            <Input
              aria-label="Profile link"
              readOnly
              value={url}
              className="min-w-0 flex-1"
              onFocus={(event) => {
                event.target.select();
              }}
            />
            <Button icon={copied ? CircleCheckFilled : Copy} onClick={copyLink}>
              {copied ? 'Copied' : 'Copy link'}
            </Button>
          </div>
        )}
        <p className="mt-4 text-pretty text-caption text-muted">
          {privacyNote(photo !== undefined)}
        </p>
        {blocker && !published && (
          <p className="mt-4 text-pretty text-body text-secondary">{blocker.text}</p>
        )}
        {error !== '' && (
          <p role="alert" className="mt-4 text-body text-danger">
            {error}
          </p>
        )}
      </DialogBody>
      <DialogActions>
        {published && (
          <Button
            variant="ghost"
            className="-ml-3 mr-auto"
            loading={publication.mutation === 'unpublish'}
            disabled={publication.mutation !== null}
            onClick={() => void publication.unpublish()}
          >
            Unpublish
          </Button>
        )}
        <Button
          variant={publishHere ? 'secondary' : 'primary'}
          loading={saving}
          disabled={!card || saving}
          onClick={() => void saveImage()}
        >
          Save image
        </Button>
        {publishHere && (
          <PublishAction
            publication={publication}
            remoteFirst={!published && blocker?.remote === true}
            disabled={!canPublish}
            onPublish={publish}
            onOpenRemote={onOpenRemote}
          />
        )}
      </DialogActions>
    </Dialog>
  );
}
