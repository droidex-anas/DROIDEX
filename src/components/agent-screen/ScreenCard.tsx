import { useContext, useRef, useState, type ReactNode } from 'react';
import { Ellipsis } from '@droidex/icons';
import { Button } from '../ui/Button';
import { Card } from '../ui/Card';
import { Menu } from '../ui/Menu';
import { RowCaret } from '../ui/Row';
import { ScreenPlace } from './screenPlace';
import './screenCard.css';

/**
 * What an agent worked in outside its files, as one card in the transcript:
 * its icon and name, what the agent is doing there, and one live screen. The
 * screen is a thumbnail while the agent works, grows to the card's width when
 * the reader opens it, and is put away once the agent is done. A screen that
 * is put away is not drawn or streamed.
 */
export function ScreenCard({
  mark,
  title,
  detail,
  doing,
  working,
  actions,
  screen: live,
}: {
  /** The app's or site's own icon, as large as the two lines beside it. */
  mark: ReactNode;
  title: string;
  /** The second line, when the agent is between steps. */
  detail: string;
  /** The step in flight, which takes the second line. */
  doing: string | null;
  working: boolean;
  actions?: ReactNode;
  /** Absent where there is nothing live to show. */
  screen?: ReactNode;
}) {
  const { picture } = useContext(ScreenPlace);
  const screen = picture === 'beside' && working ? undefined : live;
  const [open, setOpen] = useState(picture === 'large');
  const closed = working ? 'small' : 'none';
  const size = screen ? (open ? 'full' : closed) : 'none';
  const heading = (
    <>
      {mark}
      <span className="min-w-0">
        <span className="flex items-center gap-1.5">
          <span className="truncate text-body-strong text-primary">{title}</span>
          {screen && <RowCaret open={open} />}
        </span>
        <span className="mt-0.5 block truncate text-label text-muted">
          {doing ? <span className="shimmer-text">{doing}</span> : detail}
        </span>
      </span>
    </>
  );
  const row = 'screen-card-heading flex min-w-0 flex-1 items-center gap-3 self-stretch text-left';
  return (
    <Card
      elevation="flat"
      className="screen-card group/screen my-1.5 w-chat-card max-w-full"
      data-size={size}
    >
      <div className="screen-card-header flex items-center">
        {screen ? (
          <button
            type="button"
            aria-expanded={open}
            className={`${row} hover:[&_svg]:text-primary focus-visible:-outline-offset-2`}
            onClick={() => {
              setOpen(!open);
            }}
          >
            {heading}
          </button>
        ) : (
          <div className={row}>{heading}</div>
        )}
        <div className="flex shrink-0 items-center gap-1 px-2">{actions}</div>
      </div>
      {/* A thumbnail lies over the heading and takes no click of its own, so
          clicking it opens the card like the rest of the heading. */}
      <div
        className="screen-card-screen relative aspect-browser overflow-hidden rounded-lg bg-elevated"
        inert={size !== 'full'}
      >
        {size !== 'none' && screen}
      </div>
    </Card>
  );
}

/**
 * Stands behind an icon that brings no shape of its own, such as a site's. A
 * thumbnail of the site itself takes its place.
 */
export function ScreenMark({ children }: { children: ReactNode }) {
  return (
    <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-elevated text-muted group-data-[size=small]/screen:hidden">
      {children}
    </span>
  );
}

/** What a screen says while it has no picture; a thumbnail has room for the icon only. */
export function ScreenNotice({
  icon,
  children,
  action,
}: {
  icon: ReactNode;
  children: string;
  action?: ReactNode;
}) {
  return (
    <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-muted">
      {icon}
      <span className="text-caption group-data-[size=small]/screen:hidden">{children}</span>
      {action && <span className="group-data-[size=small]/screen:hidden">{action}</span>}
    </div>
  );
}

/** What else can be done with a card's page or app. */
export function ScreenMenu({ label, children }: { label: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  return (
    <>
      <Button
        ref={buttonRef}
        variant="ghost"
        size="sm"
        shape="round"
        icon={Ellipsis}
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => {
          setOpen((value) => !value);
        }}
      />
      <Menu
        open={open}
        onClose={() => {
          setOpen(false);
        }}
        anchorRef={buttonRef}
        label={label}
      >
        {children}
      </Menu>
    </>
  );
}
