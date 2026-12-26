import { downloadAppUpdate, restartToUpdate, type AppUpdate } from '../lib/appUpdate';
import { Button } from './ui/Button';

/** The one thing to do about an update now, or nothing while it works by itself. */
export function AppUpdateButton({ update }: { update: AppUpdate }) {
  switch (update.status) {
    case 'available':
      return (
        <Button size="sm" variant="update" onClick={downloadAppUpdate}>
          Download
        </Button>
      );
    case 'ready':
      return (
        <Button size="sm" variant="update" onClick={restartToUpdate}>
          Restart to update
        </Button>
      );
    case 'failed':
      return (
        <Button size="sm" onClick={downloadAppUpdate}>
          Try again
        </Button>
      );
    default:
      return null;
  }
}
