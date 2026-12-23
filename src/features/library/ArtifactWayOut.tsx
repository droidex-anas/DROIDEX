import { X } from '@droidex/icons';
import { Button } from '../../components/ui/Button';
import { Tooltip } from '../../components/ui/Tooltip';
import { BackButton } from '../../components/ui/BackButton';

/** The way out of an opened artifact: back to the Library, or closed when it lies over another view. */
export function ArtifactWayOut({ overView, onBack }: { overView: boolean; onBack: () => void }) {
  if (overView)
    return (
      <Tooltip label="Close" placement="bottom">
        <Button variant="ghost" size="sm" icon={X} aria-label="Close" onClick={onBack} />
      </Tooltip>
    );
  return (
    <>
      <BackButton to="Library" named onClick={onBack} />
      <span className="select-none text-caption text-muted/60" aria-hidden="true">
        /
      </span>
    </>
  );
}
