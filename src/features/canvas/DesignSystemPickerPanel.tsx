// The design-system picker (spec §9): search with a light or dark preview,
// Auto, the kits chosen recently, the presets and the user's kits, and New
// design system at the foot. The search field owns the keyboard: the arrows
// move the active row, Enter chooses it and Right Arrow opens its document.

import { useState, type KeyboardEvent, type ReactNode } from 'react';
import { Palette } from '@droidex/icons';
import { Button } from '../../components/ui/Button';
import { Menu } from '../../components/ui/Menu';
import { Picker, usePicker } from '../../components/ui/Picker';
import { Tooltip } from '../../components/ui/Tooltip';
import { recentDesignSystems } from './designSystemChoices';
import { pickerRows, type PickerRow } from './designSystemPickerRows';
import { sameKit, type KitList } from './designSystemsState';
import { KitThumbnail } from './KitThumbnail';
import { NewDesignSystemMenu, type FromProject } from './NewDesignSystemMenu';
import { PreviewModeToggle, type PreviewMode } from './PreviewModeToggle';
import type { DesignSystemRef, DesignSystemSource, DesignSystemSummary } from '@droidex/protocol';

export const PICKER_WIDTH_PX = 320;

export function DesignSystemPickerPanel({
  list,
  onRetry,
  current,
  onPick,
  onOpen,
  onCompose,
  fromProject,
}: {
  list: KitList;
  onRetry: () => void;
  current: DesignSystemRef;
  onPick: (kit: DesignSystemSummary, mode: PreviewMode) => void;
  /** Shows a kit's document in the canvas area; null where there is none, as on the Design home. */
  onOpen: ((kit: DesignSystemSummary) => void) | null;
  onCompose: (kind: DesignSystemSource['kind'], mode: PreviewMode) => void;
  fromProject: FromProject | null;
}) {
  const [query, setQuery] = useState('');
  const [mode, setMode] = useState<PreviewMode>(current.mode);
  // Read once per opening: choosing a kit closes the picker.
  const [recentIds] = useState(() => recentDesignSystems().map((choice) => choice.ref.id));

  const searching = query.trim() !== '';
  const systems = list.status === 'listed' ? list.systems : [];
  const { auto, recent, presets, yours } = pickerRows(systems, query, recentIds);
  const rows = [...auto, ...recent, ...presets, ...yours];
  // An unfiltered list opens on the current kit, a search on its first match.
  const picker = usePicker(
    rows.length,
    searching ? 0 : rows.findIndex((row) => sameKit(row.kit, current)),
    rows.map((row) => row.key),
  );
  const active = picker.active < 0 ? undefined : rows[picker.active];
  const canOpen = (row: PickerRow) => onOpen !== null && row.kit.kind !== 'auto';

  // Right Arrow opens the active kit's document, once the caret is at the end of the search.
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    const caretAtEnd = event.currentTarget.selectionStart === query.length;
    if (event.key !== 'ArrowRight' || !caretAtEnd || !active || !canOpen(active)) return;
    event.preventDefault();
    onOpen?.(active.kit);
  };

  const option = (row: PickerRow) => (
    <KitOption
      key={row.key}
      index={rows.indexOf(row)}
      row={row}
      mode={mode}
      isActive={row === active}
      isCurrent={sameKit(row.kit, current)}
      onPick={() => {
        onPick(row.kit, mode);
      }}
      onOpen={canOpen(row) ? () => onOpen?.(row.kit) : null}
    />
  );

  return (
    <Picker state={picker}>
      <Picker.Search
        aria-label="Search design systems"
        placeholder="Search design systems"
        value={query}
        onChange={(event) => {
          setQuery(event.target.value);
        }}
        onKeyDown={onKeyDown}
      >
        <PreviewModeToggle mode={mode} onChange={setMode} />
      </Picker.Search>

      <Picker.List label="Design systems">
        {list.status === 'loading' && <Menu.Note role="status">Reading design systems…</Menu.Note>}
        {list.status === 'failed' && (
          <>
            <Menu.Note role="alert">{list.message}</Menu.Note>
            <Button size="sm" className="mx-2 mb-2" onClick={onRetry}>
              Try again
            </Button>
          </>
        )}
        {list.status === 'listed' && searching && rows.length === 0 && (
          <Menu.Note>No design system by that name.</Menu.Note>
        )}
        {auto.map(option)}
        {recent.length > 0 && <OptionGroup label="Recent">{recent.map(option)}</OptionGroup>}
        {presets.length > 0 && <OptionGroup label="Presets">{presets.map(option)}</OptionGroup>}
        {list.status === 'listed' && (yours.length > 0 || !searching) && (
          <OptionGroup label="Yours">
            {yours.length > 0 ? (
              yours.map(option)
            ) : (
              <Menu.Note>None yet. Start one from New design system.</Menu.Note>
            )}
          </OptionGroup>
        )}
      </Picker.List>

      <Picker.Footer>
        <NewDesignSystemMenu
          onCompose={(kind) => {
            onCompose(kind, mode);
          }}
          fromProject={fromProject}
        />
      </Picker.Footer>
    </Picker>
  );
}

function OptionGroup({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div role="group" aria-label={label}>
      <Menu.Label>{label}</Menu.Label>
      {children}
    </div>
  );
}

function KitOption({
  index,
  row,
  mode,
  isActive,
  isCurrent,
  onPick,
  onOpen,
}: {
  index: number;
  row: PickerRow;
  mode: PreviewMode;
  isActive: boolean;
  isCurrent: boolean;
  onPick: () => void;
  onOpen: (() => void) | null;
}) {
  const { kit } = row;
  return (
    <Picker.Option index={index} checked={isCurrent} onSelect={onPick}>
      {kit.kind === 'auto' ? (
        <span className="flex aspect-kit w-16 shrink-0 items-center justify-center rounded-sm text-muted">
          <Palette aria-hidden className="size-icon-sm" />
        </span>
      ) : (
        <KitThumbnail kit={kit} mode={mode} size="row" />
      )}
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="flex min-w-0 items-center gap-1.5">
          <span className="truncate">{kit.name}</span>
          {kit.proposal && (
            <Tooltip label="Proposed changes">
              <span
                role="img"
                aria-label="Proposed changes"
                className="size-1.5 rounded-full bg-accent"
              />
            </Tooltip>
          )}
        </span>
        {kit.kind === 'auto' && (
          <Menu.Description>Styles from the request and the canvas</Menu.Description>
        )}
      </span>
      {isActive && onOpen && (
        <Button
          variant="ghost"
          size="sm"
          tabIndex={-1}
          aria-label={`Open ${kit.name}`}
          onClick={(event) => {
            event.stopPropagation();
            onOpen();
          }}
        >
          Open
        </Button>
      )}
    </Picker.Option>
  );
}
