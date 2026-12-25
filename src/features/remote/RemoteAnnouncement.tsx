import { Announcement } from '../../components/ui/Announcement';
import { Button } from '../../components/ui/Button';
import { useStoreDispatch } from '../../hooks/useStore';
import { RemoteFilm } from './RemoteFilm';

export default function RemoteAnnouncement({ onClose }: { onClose: () => void }) {
  const dispatch = useStoreDispatch();
  return (
    <Announcement
      name="Remote"
      title="Your laptop, from your phone"
      lead="Pair once, then read, answer and start work from any browser. Everything is end-to-end encrypted."
      sky="teal"
      art={<RemoteFilm />}
      action={
        <Button
          variant="primary"
          onClick={() => {
            onClose();
            dispatch({
              type: 'OPEN_SETTINGS',
              request: { tab: 'Remote', step: 'claim-username' },
            });
          }}
        >
          Set up Remote
        </Button>
      }
      onClose={onClose}
    />
  );
}
