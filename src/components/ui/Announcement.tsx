import type { ReactNode } from 'react';
import { X, type IconComponent } from '@droidex/icons';
import { Badge } from './Badge';
import { Button } from './Button';
import { Dialog, DialogTitle } from './Dialog';

interface AnnouncementProps {
  title: string;
  /** What it does for you, in a sentence or two. */
  lead: string;
  /** Three at most. */
  points: { icon: IconComponent; text: string }[];
  /** What you can do about it, the primary one first. */
  actions: ReactNode;
  /** The thing itself, filling its half up to the edges. */
  art: ReactNode;
  onClose: () => void;
}

/** Shows you something new in DROIDEX. The caller sees to it that it comes only once. */
export function Announcement({ title, lead, points, actions, art, onClose }: AnnouncementProps) {
  return (
    <Dialog size="content" onClose={onClose}>
      <div className="no-scrollbar relative -m-6 grid min-h-0 overflow-y-auto rounded-2xl sm:grid-cols-2 sm:overflow-hidden">
        <div className="flex min-h-0 flex-col items-start p-8 sm:overflow-y-auto">
          <Badge tone="accent">New</Badge>
          <DialogTitle large className="mt-4">
            {title}
          </DialogTitle>
          <p className="mt-2 text-pretty text-prose text-secondary">{lead}</p>
          <ul className="mb-10 mt-8 flex flex-col gap-4">
            {points.map(({ icon: Icon, text }) => (
              <li key={text} className="flex gap-2.5 text-body text-secondary">
                <Icon className="mt-px size-icon-md shrink-0 text-muted" aria-hidden="true" />
                <span className="text-pretty">{text}</span>
              </li>
            ))}
          </ul>
          <div className="mt-auto flex w-full flex-col gap-2">{actions}</div>
        </div>
        <div className="relative order-first min-h-80 sm:order-none">{art}</div>
        {/* Button sets its own `relative`, so the wrapper does the positioning. */}
        <div className="absolute right-3 top-3">
          <Button size="sm" icon={X} aria-label="Close" onClick={onClose} />
        </div>
      </div>
    </Dialog>
  );
}
