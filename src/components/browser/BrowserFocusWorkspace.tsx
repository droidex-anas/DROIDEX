import { useStoreSelector } from '../../hooks/useStore';
import { BrowserActivityLine } from './BrowserActivityLine';
import BrowserWorkspace from './BrowserWorkspace';

export function BrowserFocusWorkspace({
  expanded,
  onToggleExpanded,
}: {
  expanded: boolean;
  onToggleExpanded: () => void;
}) {
  const appSessionId = useStoreSelector((state) => state.activeAppSessionId);

  return (
    <div className="relative h-full min-h-0">
      <BrowserWorkspace
        expanded={expanded}
        onToggleExpanded={onToggleExpanded}
        activity={
          expanded && appSessionId ? <BrowserActivityLine appSessionId={appSessionId} /> : null
        }
      />
    </div>
  );
}
