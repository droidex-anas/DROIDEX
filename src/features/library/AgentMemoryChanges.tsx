import { useState } from 'react';
import { ChevronDown, ChevronRight, Undo } from '@droidex/icons';
import { Button } from '../../components/ui/Button';
import { Tooltip } from '../../components/ui/Tooltip';
import { formatRelativeTime } from './libraryFormat';
import type { AgentMemoryChange, AgentMemoryChangeGroup } from './memoryGrouping';

const COLLAPSED_COUNT = 3;

const ACTION_LABEL: Record<AgentMemoryChange['action'], string> = {
  added: 'Added',
  replaced: 'Replaced',
  retired: 'Retired',
};

const ROW =
  'group flex h-11 items-center gap-3 rounded-lg px-3 transition-colors duration-150 hover:bg-elevated';

function changeDetail(who: string, change: AgentMemoryChange): string {
  const why = change.action === 'retired' ? change.entry.retiredReason : change.entry.sourceQuote;
  const was = change.replaced ? `Was: ${change.replaced.text}` : undefined;
  return [who, why, was].filter(Boolean).join(' · ');
}

function ChangeRow({
  who,
  change,
  undoingId,
  onUndo,
}: {
  who: string;
  change: AgentMemoryChange;
  undoingId: string | null;
  onUndo: (id: string) => void;
}) {
  return (
    <div className={ROW}>
      <Tooltip label={changeDetail(who, change)} placement="top" className="min-w-0 flex-1">
        <div className="flex h-11 min-w-0 items-center gap-4">
          <span className="w-36 shrink-0 truncate text-body-strong text-primary">
            {ACTION_LABEL[change.action]}
          </span>
          <span className="min-w-0 flex-1 truncate text-body text-muted">{change.entry.text}</span>
        </div>
      </Tooltip>
      <div className="relative flex h-7 w-36 shrink-0 items-center justify-end">
        <span className="pointer-events-none truncate text-caption tabular-nums text-muted opacity-0 transition-opacity duration-150 ease-out can-hover:opacity-100 can-hover:group-focus-within:opacity-0 can-hover:group-hover:opacity-0">
          {formatRelativeTime(change.at)}
        </span>
        <div className="can-hover:pointer-events-none absolute inset-y-0 right-0 flex items-center can-hover:opacity-0 transition-opacity duration-150 ease-out group-focus-within:pointer-events-auto group-focus-within:opacity-100 group-hover:pointer-events-auto group-hover:opacity-100">
          <Tooltip label="Undo this change" placement="top">
            <Button
              variant="ghost"
              size="sm"
              icon={Undo}
              loading={undoingId === change.entry.id}
              disabled={undoingId !== null}
              onClick={() => {
                onUndo(change.entry.id);
              }}
            >
              Undo
            </Button>
          </Tooltip>
        </div>
      </div>
    </div>
  );
}

/** What agents changed in memory lately, by session, each change with a way to take it back. */
export function AgentMemoryChanges({
  groups,
  onUndo,
}: {
  groups: readonly AgentMemoryChangeGroup[];
  onUndo: (id: string) => Promise<void>;
}) {
  const [showAll, setShowAll] = useState(false);
  const [openWho, setOpenWho] = useState<string | null>(null);
  const [undoingId, setUndoingId] = useState<string | null>(null);
  if (groups.length === 0) return null;
  const shown = showAll ? groups : groups.slice(0, COLLAPSED_COUNT);

  const undo = (id: string) => {
    setUndoingId(id);
    void onUndo(id).finally(() => {
      setUndoingId(null);
    });
  };

  return (
    <section className="space-y-1">
      <h3 className="px-3 pb-1 text-caption font-medium text-muted">Changed by agents</h3>
      <div className="space-y-0.5">
        {shown.map((group) => {
          if (group.changes.length === 1) {
            return (
              <ChangeRow
                key={group.who}
                who={group.who}
                change={group.changes[0]}
                undoingId={undoingId}
                onUndo={undo}
              />
            );
          }
          const open = openWho === group.who;
          const Chevron = open ? ChevronDown : ChevronRight;
          return (
            <div key={group.who}>
              <button
                type="button"
                aria-expanded={open}
                className={`${ROW} w-full text-left outline-none focus-visible:bg-elevated`}
                onClick={() => {
                  setOpenWho(open ? null : group.who);
                }}
              >
                <span className="flex w-36 shrink-0 items-center gap-1.5 text-body-strong text-primary">
                  <span className="truncate">{String(group.changes.length)} changes</span>
                  <Chevron className="size-icon-sm shrink-0 text-muted" aria-hidden />
                </span>
                <span className="ml-1 min-w-0 flex-1 truncate text-body text-muted">
                  {group.who}
                </span>
                <span className="w-36 shrink-0 truncate text-right text-caption tabular-nums text-muted">
                  {formatRelativeTime(group.at)}
                </span>
              </button>
              {open && (
                <div className="space-y-0.5">
                  {group.changes.map((change) => (
                    <ChangeRow
                      key={change.entry.id}
                      who={group.who}
                      change={change}
                      undoingId={undoingId}
                      onUndo={undo}
                    />
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>
      {groups.length > COLLAPSED_COUNT && (
        <div className="px-1">
          <Button
            variant="ghost"
            size="sm"
            aria-expanded={showAll}
            onClick={() => {
              setShowAll((prev) => !prev);
            }}
          >
            {showAll ? 'Show fewer' : `Show ${String(groups.length - COLLAPSED_COUNT)} more`}
          </Button>
        </div>
      )}
    </section>
  );
}
