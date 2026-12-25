import type { RefObject } from 'react';
import type { ArtifactVersionRecord } from '@droidex/protocol';
import { cn } from '../../components/ui/cn';
import { ITEM_HIGHLIGHT, ITEM_ROW, Menu } from '../../components/ui/Menu';
import { PickedMark } from '../../components/ui/PickedMark';
import { Popover } from '../../components/ui/Popover';
import { versionSittings } from './versionSittings';

function dayName(at: number): string {
  const day = new Date(at).toDateString();
  const yesterday = new Date();
  yesterday.setDate(yesterday.getDate() - 1);
  if (day === new Date().toDateString()) return 'Today';
  if (day === yesterday.toDateString()) return 'Yesterday';
  return new Date(at).toLocaleDateString(undefined, { dateStyle: 'medium' });
}

function timeOf(at: number): string {
  return new Date(at).toLocaleTimeString(undefined, { timeStyle: 'short' });
}

/** When a version was saved: "Today, 6:24 PM". */
export function versionMoment({ createdAt }: ArtifactVersionRecord): string {
  return `${dayName(createdAt)}, ${timeOf(createdAt)}`;
}

/** A document's versions, newest first; picking one shows it on the page. */
export function VersionHistory({
  open,
  anchorRef,
  versions,
  current,
  shown,
  onShow,
  onClose,
}: {
  open: boolean;
  anchorRef: RefObject<HTMLElement | null>;
  versions: readonly ArtifactVersionRecord[];
  /** The version number the document stands at. */
  current: number;
  /** The version number on the page. */
  shown: number;
  onShow: (version: ArtifactVersionRecord) => void;
  onClose: () => void;
}) {
  const saved = versionSittings(versions);
  return (
    <Popover
      open={open}
      anchorRef={anchorRef}
      label="Version history"
      placement="bottom-end"
      width={260}
      onClose={onClose}
      className="p-1.5"
    >
      <Menu.Label>Version history</Menu.Label>
      <div className="-mr-1.5 max-h-72 overflow-y-auto pr-1.5">
        {saved.map((version) => (
          <button
            key={version.id}
            type="button"
            aria-pressed={version.version === shown}
            onClick={() => {
              onShow(version);
            }}
            className={cn(ITEM_ROW, ITEM_HIGHLIGHT.pointer, 'cursor-pointer text-primary')}
          >
            <span className="min-w-0 flex-1 truncate tabular-nums">
              {version.version === current ? 'Current version' : versionMoment(version)}
            </span>
            {version.authorKind === 'agent' && <Menu.Meta>Agent</Menu.Meta>}
            {version.version === shown && <PickedMark />}
          </button>
        ))}
        {saved.length === 1 && <Menu.Note>Earlier versions show here once you edit.</Menu.Note>}
      </div>
    </Popover>
  );
}
