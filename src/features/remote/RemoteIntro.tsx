import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { RemoteFacts } from './RemoteFacts';
import { RemoteFilm } from './RemoteFilm';
import '../../components/ui/announcement.css';

/** What Settings shows before Remote is set up: how it works, and the way in. */
export function RemoteIntro({ onStart }: { onStart: () => void }) {
  return (
    <Card>
      <div className="announcement-sky relative overflow-hidden">
        <div className="absolute inset-0">
          <RemoteFilm />
        </div>
      </div>
      <div className="flex flex-wrap items-end justify-between gap-6 p-6">
        <RemoteFacts />
        <Button variant="primary" data-primary className="phone:w-full" onClick={onStart}>
          Set up Remote
        </Button>
      </div>
    </Card>
  );
}
