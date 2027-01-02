import { Button } from '../../components/ui/Button';
import { PictureCard } from '../connections/PictureCard';
import { ScenePhone } from '../scenes/Devices';
import { Horizon, MacBook } from '../scenes/Machines';

/** What Settings shows before Remote is set up, and the way in. */
export function RemoteIntro({ onStart }: { onStart: () => void }) {
  return (
    <PictureCard
      picture={
        <Horizon stage="linked" wide>
          <MacBook shows="new" />
          <ScenePhone width={84}>
            <div className="machine-phone" />
          </ScenePhone>
        </Horizon>
      }
      title="Your chats, on your phone"
      line="Open DROIDEX from any phone or browser."
    >
      <Button variant="primary" data-primary className="w-48" onClick={onStart}>
        Set up Remote
      </Button>
    </PictureCard>
  );
}
