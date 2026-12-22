import { ArrowLeft, X } from '@droidex/icons';
import { Button } from '../../components/ui/Button';
import { Tooltip } from '../../components/ui/Tooltip';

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
      <Tooltip label="Back to Library" placement="bottom">
        <Button variant="ghost" size="sm" icon={ArrowLeft} onClick={onBack}>
          Library
        </Button>
      </Tooltip>
      <span className="select-none text-caption text-muted/60" aria-hidden="true">
        /
      </span>
    </>
  );
}
