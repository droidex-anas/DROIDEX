import { useRef, type CSSProperties, type ReactNode } from 'react';
import { X } from '@droidex/icons';
import type { PresenceColor } from '../../lib/themeTokens';
import { Button } from './Button';
import { Dialog, DialogTitle } from './Dialog';
import './announcement.css';

interface AnnouncementProps {
  /** What it is called in the app, so it can be found again. */
  name: string;
  title: string;
  /** What it does for you, in a sentence or two. */
  lead: string;
  /** The way there: one button. */
  action: ReactNode;
  /** The thing itself, over the sky. It is a picture: the words say the same. */
  art: ReactNode;
  /** The colour of the sky behind it. */
  sky: PresenceColor;
  onClose: () => void;
}

/**
 * Shows something new in DROIDEX: the thing itself on top, a few words under it.
 * `Announcements` decides when, and sees to it that it comes only once.
 */
export function Announcement({ name, title, lead, action, art, sky, onClose }: AnnouncementProps) {
  const wordsRef = useRef<HTMLDivElement>(null);
  return (
    // It opens by itself, so the focus goes to its words and no stray key presses a button.
    <Dialog size="form" onClose={onClose} initialFocusRef={wordsRef}>
      <div className="no-scrollbar relative -m-6 min-h-0 overflow-y-auto rounded-lg">
        <div
          className="announcement-sky relative overflow-hidden"
          style={{ '--sky': `var(--presence-${sky})` } as CSSProperties}
        >
          <div className="absolute inset-0">{art}</div>
        </div>
        <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-4 p-6">
          <div ref={wordsRef} tabIndex={-1} className="min-w-0 flex-1 outline-none">
            <p className="text-label text-muted">{name}</p>
            <DialogTitle className="mt-1">{title}</DialogTitle>
            <p className="mt-2 text-pretty text-body text-secondary">{lead}</p>
          </div>
          <div className="flex shrink-0 items-center gap-2">{action}</div>
        </div>
        {/* Button sets its own `relative`, so the wrapper does the positioning. */}
        <div className="absolute right-3 top-3 z-10">
          <Button size="sm" icon={X} aria-label="Close" onClick={onClose} />
        </div>
      </div>
    </Dialog>
  );
}
