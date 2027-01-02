import { Button } from '../../components/ui/Button';
import { PictureCard } from '../connections/PictureCard';
import { PhonePicture } from './PhonePicture';

/** What Settings shows before Remote is set up, and the way in. */
export function RemoteIntro({ onStart }: { onStart: () => void }) {
  return (
    <PictureCard
      picture={<PhonePicture stage="linked" wide />}
      title="Your chats, on your phone"
      line="Open DROIDEX from any phone or browser."
    >
      <Button variant="primary" data-primary className="w-48" onClick={onStart}>
        Set up Remote
      </Button>
    </PictureCard>
  );
}
