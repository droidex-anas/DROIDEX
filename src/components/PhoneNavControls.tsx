import { createContext, useContext, useState, type ReactNode } from 'react';
import { PanelLeft, Plus } from '@droidex/icons';
import { useStoreDispatch, useStoreSelector } from '../hooks/useStore';
import { resolveNewChatCwd } from '../lib/workspaces';
import { defaultExecutionModeForCwd } from '../lib/worktreeStartPreference';
import { Button } from './ui/Button';

interface PhoneNav {
  open: boolean;
  /** The drawer could not load, so there is nothing to open. */
  failed: boolean;
  setOpen: (open: boolean) => void;
  fail: () => void;
}

const PhoneNavContext = createContext<PhoneNav | null>(null);

/**
 * Whether the phone's navigation drawer is open. Held here rather than in the
 * app, so opening and closing the drawer re-renders the drawer and its button
 * instead of every surface on screen, which held up the slide's start.
 */
export function PhoneNavProvider({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const [failed, setFailed] = useState(false);
  const nav: PhoneNav = {
    open: open && !failed,
    failed,
    setOpen,
    fail: () => {
      setOpen(false);
      setFailed(true);
    },
  };
  return <PhoneNavContext value={nav}>{children}</PhoneNavContext>;
}

export function usePhoneNav(): PhoneNav {
  const nav = useContext(PhoneNavContext);
  if (!nav) throw new Error('usePhoneNav is used outside PhoneNavProvider');
  return nav;
}

/** What the left end of every phone screen's top row holds. */
export function PhoneNavControls() {
  const nav = usePhoneNav();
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
      {!nav.failed && (
        <Button
          variant="ghost"
          size="sm"
          icon={PanelLeft}
          aria-label="Open navigation"
          aria-expanded={nav.open}
          onClick={() => {
            nav.setOpen(true);
          }}
          className="touch-target"
        />
      )}
      <Button
        variant="ghost"
        size="sm"
        icon={Plus}
        aria-label="New chat"
        onClick={() => {
          dispatch({ type: 'START_CHAT', cwd, executionMode: defaultExecutionModeForCwd(cwd) });
        }}
        className="touch-target"
      />
    </>
  );
}
