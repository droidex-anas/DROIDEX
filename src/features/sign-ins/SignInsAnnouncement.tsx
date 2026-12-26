import { Announcement } from '../../components/ui/Announcement';
import { Button } from '../../components/ui/Button';
import { useStoreDispatch } from '../../hooks/useStore';
import { SignInsFilm } from './SignInsFilm';

export default function SignInsAnnouncement({ onClose }: { onClose: () => void }) {
  const dispatch = useStoreDispatch();
  return (
    <Announcement
      name="Passwords & keys"
      title="Agents can use your logins, when you say so"
      lead="Import your sign-ins from Chrome or save a password. Agents ask before they use a saved one, and never get to see it."
      sky="green"
      art={<SignInsFilm />}
      action={
        <Button
          variant="primary"
          onClick={() => {
            onClose();
            dispatch({ type: 'OPEN_SETTINGS', request: { tab: 'Passwords & keys' } });
          }}
        >
          Set it up
        </Button>
      }
      onClose={onClose}
    />
  );
}
