import { Announcement } from '../../components/ui/Announcement';
import { Button } from '../../components/ui/Button';
import { useStoreDispatch } from '../../hooks/useStore';
import { SuggestionsFilm } from './SuggestionsFilm';

export default function SuggestionsAnnouncement({ onClose }: { onClose: () => void }) {
  const dispatch = useStoreDispatch();
  return (
    <Announcement
      name="Suggestions, in beta"
      title="Your next prompt, already written"
      lead="Press Tab to use the one that appears after a reply. New chats bring back work you left for later."
      sky="blue"
      art={<SuggestionsFilm />}
      action={
        <Button
          variant="primary"
          onClick={() => {
            onClose();
            dispatch({ type: 'OPEN_SETTINGS', request: { tab: 'Suggestions' } });
          }}
        >
          Turn on in Settings
        </Button>
      }
      onClose={onClose}
    />
  );
}
