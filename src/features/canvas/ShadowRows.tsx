// The Effects section's shadows: one row per kit shadow token the element
// draws, then a button that adds one. A pick or removal writes the whole list
// as one stacked shadow; a shadow drawn other than from kit tokens shows raw,
// in a single row.

import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Plus, Trash } from '@droidex/icons';
import { Button } from '../../components/ui/Button';
import { Tooltip } from '../../components/ui/Tooltip';
import { Labelled } from './ElementPanelRows';
import { shadowTokens } from './panelValues';
import { OptionPopover, ValuePickerField, type ValueOption } from './ValuePickerField';

const EMPTY_OPTIONS: ValueOption[] = [];

interface ShadowRowsProps {
  /** The element's shadow as the panel shows it. */
  shadow: string;
  /** The kit's shadow tokens; undefined until they load. */
  options: ValueOption[] | undefined;
  disabled: boolean;
  onPick: (value: string) => void;
  onHover: (value: string | null) => void;
}

export const ShadowRows = memo(function ShadowRows({
  shadow,
  options,
  disabled,
  onPick,
  onHover,
}: ShadowRowsProps) {
  const rows = useRef<(HTMLDivElement | null)[]>([]);
  /** The row whose picker takes the focus once a removal has drawn the rows left. */
  const focusAfterRemove = useRef<number | null>(null);
  useEffect(() => {
    if (focusAfterRemove.current === null) return;
    const row = rows.current[focusAfterRemove.current];
    focusAfterRemove.current = null;
    row?.querySelector<HTMLElement>('[aria-haspopup="listbox"]')?.focus();
  });
  const tokens = options ?? EMPTY_OPTIONS;
  const layers = shadowTokens(shadow, tokens);
  const off = disabled || tokens.length === 0;
  const note = options?.length === 0 && 'This kit defines no shadows.';
  const latest = useRef({ layers, onPick, onHover });
  useLayoutEffect(() => {
    latest.current = { layers, onPick, onHover };
  });
  const replaceLayer = useCallback((index: number, token: string) => {
    const { layers: current, onPick: pick } = latest.current;
    if (!current) return;
    pick(current.map((layer, at) => (at === index ? token : layer)).join(', '));
  }, []);
  const previewReplaceLayer = useCallback((index: number, token: string | null) => {
    const { layers: current, onHover: hover } = latest.current;
    if (!current) return;
    hover(
      token === null ? null : current.map((layer, at) => (at === index ? token : layer)).join(', '),
    );
  }, []);
  const removeLayer = useCallback((index: number) => {
    const { layers: current, onPick: pick } = latest.current;
    if (!current) return;
    // The next row moves up into this one's place; the last hands it to the one above.
    focusAfterRemove.current = Math.min(index, current.length - 2);
    pick(current.filter((_, at) => at !== index).join(', '));
  }, []);
  const addLayer = useCallback((token: string) => {
    const { layers: current, onPick: pick } = latest.current;
    if (!current) return;
    pick([...current, token].join(', '));
  }, []);
  const previewAddLayer = useCallback((token: string | null) => {
    const { layers: current, onHover: hover } = latest.current;
    if (!current) return;
    hover(token === null ? null : [...current, token].join(', '));
  }, []);
  const setRowRef = useCallback((index: number, node: HTMLDivElement | null) => {
    rows.current[index] = node;
  }, []);
  if (layers === null || layers.length === 0)
    return (
      <Labelled label="Shadow" note={note}>
        <ValuePickerField
          label="Shadow"
          options={tokens}
          value={shadow}
          face={shadow === 'none' ? 'None' : shadow}
          disabled={off}
          onPick={onPick}
          onActive={onHover}
        />
      </Labelled>
    );
  // A shadow has no none to write, so the last one is changed, not removed.
  return (
    <>
      {layers.map((layer, index) => (
        <ShadowLayerRow
          key={index}
          index={index}
          layer={layer}
          tokens={tokens}
          disabled={disabled}
          pickerDisabled={off}
          canRemove={layers.length > 1}
          onReplace={replaceLayer}
          onPreviewReplace={previewReplaceLayer}
          onRemove={removeLayer}
          onRowRef={setRowRef}
        />
      ))}
      <Labelled label="">
        <AddShadow options={tokens} disabled={off} onPick={addLayer} onActive={previewAddLayer} />
      </Labelled>
    </>
  );
});

const ShadowLayerRow = memo(function ShadowLayerRow({
  index,
  layer,
  tokens,
  disabled,
  pickerDisabled,
  canRemove,
  onReplace,
  onPreviewReplace,
  onRemove,
  onRowRef,
}: {
  index: number;
  layer: string;
  tokens: ValueOption[];
  disabled: boolean;
  pickerDisabled: boolean;
  canRemove: boolean;
  onReplace: (index: number, token: string) => void;
  onPreviewReplace: (index: number, token: string | null) => void;
  onRemove: (index: number) => void;
  onRowRef: (index: number, node: HTMLDivElement | null) => void;
}) {
  const name = index === 0 ? 'Shadow' : `Shadow ${String(index + 1)}`;
  const handlePick = useCallback(
    (token: string) => {
      onReplace(index, token);
    },
    [index, onReplace],
  );
  const handleActive = useCallback(
    (token: string | null) => {
      onPreviewReplace(index, token);
    },
    [index, onPreviewReplace],
  );
  const handleRemove = useCallback(() => {
    onRemove(index);
  }, [index, onRemove]);
  const handleRef = useCallback(
    (node: HTMLDivElement | null) => {
      onRowRef(index, node);
    },
    [index, onRowRef],
  );
  return (
    <Labelled label={index === 0 ? 'Shadow' : ''}>
      <div ref={handleRef} className="flex items-center gap-1">
        <div className="min-w-0 flex-1">
          <ValuePickerField
            label={name}
            options={tokens}
            value={layer}
            disabled={pickerDisabled}
            onPick={handlePick}
            onActive={handleActive}
          />
        </div>
        {canRemove && (
          <Tooltip label="Remove shadow">
            <Button
              variant="ghost"
              size="sm"
              icon={Trash}
              aria-label={`Remove ${name}`}
              disabled={disabled}
              onClick={handleRemove}
            />
          </Tooltip>
        )}
      </div>
    </Labelled>
  );
});

function AddShadow({
  options,
  disabled,
  onPick,
  onActive,
}: {
  options: ValueOption[];
  disabled: boolean;
  onPick: (token: string) => void;
  onActive: (token: string | null) => void;
}) {
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        ref={anchor}
        variant="ghost"
        size="sm"
        icon={Plus}
        aria-haspopup="listbox"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => {
          setOpen((was) => !was);
        }}
      >
        Add shadow
      </Button>
      <OptionPopover
        label="Add shadow"
        options={options}
        value=""
        disabled={disabled}
        anchorRef={anchor}
        open={open}
        onClose={() => {
          setOpen(false);
        }}
        onPick={onPick}
        onActive={onActive}
      />
    </>
  );
}
