import { PanelLeft, Plus } from '@droidex/icons';
import { useStoreDispatch, useStoreSelector } from '../hooks/useStore';
import { resolveNewChatCwd } from '../lib/workspaces';
import { Button } from './ui/Button';

/** What the left end of every phone screen's top row holds. */
export function PhoneNavControls({
  navOpen,
  onOpenNav,
}: {
  navOpen: boolean;
  /** Absent when the drawer could not load, so there is nothing to open. */
  onOpenNav?: () => void;
}) {
  const dispatch = useStoreDispatch();
  // New chat follows the active session's folder, as the sidebar's does.
  const cwd = useStoreSelector((current) =>
    resolveNewChatCwd(
      current.activeAppSessionId ? current.sessions[current.activeAppSessionId] : null,
      current.draftChat,
    ),
  );
  return (
    <>
      {onOpenNav && (
        <Button
          variant="ghost"
          size="sm"
          icon={PanelLeft}
          aria-label="Open navigation"
          aria-expanded={navOpen}
          onClick={onOpenNav}
          className="touch-target"
        />
      )}
      <Button
        variant="ghost"
        size="sm"
        icon={Plus}
        aria-label="New chat"
        onClick={() => {
          dispatch({ type: 'START_CHAT', cwd, executionMode: cwd ? 'worktree' : 'local' });
        }}
        className="touch-target"
      />
    </>
  );
}
