// The selected frame's size, typed or picked from the screens, pages, posts and
// marks designs are usually built for. Either one is a single layout write,
// which the board makes.

import { Fragment, useState, type KeyboardEvent, type RefObject } from 'react';
import { RotateCcw } from '@droidex/icons';
import { Button } from '../../components/ui/Button';
import { Input } from '../../components/ui/Field';
import { Menu } from '../../components/ui/Menu';
import { Picker, usePicker } from '../../components/ui/Picker';
import { Popover } from '../../components/ui/Popover';
import { Tooltip } from '../../components/ui/Tooltip';
import { MAX_FRAME_PX, MIN_FRAME_PX } from './canvasGeometry';
import { FRAME_PRESETS, PRESET_GROUPS } from './framePresets';
import type { FrameRect } from '@droidex/protocol';

export interface FrameSize {
  width: number;
  height: number;
}

export function FrameSizeMenu({
  open,
  onClose,
  anchorRef,
  rect,
  onResize,
}: {
  open: boolean;
  onClose: () => void;
  anchorRef: RefObject<HTMLElement | null>;
  rect: FrameRect;
  onResize: (size: FrameSize) => void;
}) {
  const resize = (size: FrameSize) => {
    onClose();
    onResize(size);
  };
  return (
    <Popover
      open={open}
      onClose={onClose}
      anchorRef={anchorRef}
      label="Frame size"
      placement="bottom"
      width={240}
    >
      <SizeFields rect={rect} onResize={resize} />
      <PresetList rect={rect} onResize={resize} />
    </Popover>
  );
}

// The presets in their groups, in the order the keys walk them.
const PRESETS = PRESET_GROUPS.flatMap((group) =>
  FRAME_PRESETS.filter((preset) => preset.group === group),
);

function PresetList({ rect, onResize }: { rect: FrameRect; onResize: (size: FrameSize) => void }) {
  const fits = (preset: FrameSize) => rect.width === preset.width && rect.height === preset.height;
  const picker = usePicker(PRESETS.length, PRESETS.findIndex(fits));
  return (
    <Picker state={picker}>
      <Picker.List label="Frame sizes" className="pt-0">
        {PRESETS.map((preset, index) => (
          <Fragment key={preset.name}>
            {preset.group !== PRESETS[index - 1]?.group && <Menu.Label>{preset.group}</Menu.Label>}
            <Picker.Option
              index={index}
              checked={fits(preset)}
              onSelect={() => {
                onResize({ width: preset.width, height: preset.height });
              }}
            >
              <span className="min-w-0 flex-1 truncate">{preset.name}</span>
              <Menu.Meta>{`${String(preset.width)} × ${String(preset.height)}`}</Menu.Meta>
            </Picker.Option>
          </Fragment>
        ))}
      </Picker.List>
    </Picker>
  );
}

/** Width and height as typed; Enter in either sets both. */
function SizeFields({ rect, onResize }: { rect: FrameRect; onResize: (size: FrameSize) => void }) {
  const [width, setWidth] = useState(String(Math.round(rect.width)));
  const [height, setHeight] = useState(String(Math.round(rect.height)));
  const [refused, setRefused] = useState(false);
  const submit = () => {
    const size = { width: dimension(width), height: dimension(height) };
    if (size.width === null || size.height === null) {
      setRefused(true);
      return;
    }
    onResize({ width: size.width, height: size.height });
  };
  const field = (label: 'Width' | 'Height', value: string, onChange: (next: string) => void) => (
    <Input
      variant="compact"
      aria-label={label}
      inputMode="numeric"
      value={value}
      invalid={refused && dimension(value) === null}
      leading={<span className="pr-1.5">{label[0]}</span>}
      className="tabular-nums"
      onFocus={(event) => {
        event.currentTarget.select();
      }}
      onChange={(event) => {
        onChange(event.target.value);
      }}
      onKeyDown={(event: KeyboardEvent<HTMLInputElement>) => {
        if (event.key !== 'Enter') return;
        event.preventDefault();
        submit();
      }}
    />
  );
  return (
    <div className="flex flex-col gap-1.5 p-1.5">
      <div className="flex items-center gap-1.5">
        {field('Width', width, setWidth)}
        {field('Height', height, setHeight)}
        <Tooltip label="Swap width and height">
          <Button
            variant="ghost"
            icon={RotateCcw}
            aria-label="Swap width and height"
            onClick={() => {
              onResize({ width: Math.round(rect.height), height: Math.round(rect.width) });
            }}
          />
        </Tooltip>
      </div>
      {refused && (dimension(width) === null || dimension(height) === null) && (
        <Menu.Note role="alert" className="tabular-nums">
          {`Width and height run from ${String(MIN_FRAME_PX)} to ${String(MAX_FRAME_PX)}.`}
        </Menu.Note>
      )}
    </div>
  );
}

/** A typed size in whole pixels, or null when it is not one a frame can take. */
function dimension(typed: string): number | null {
  const value = Math.round(Number(typed));
  return typed.trim() !== '' && value >= MIN_FRAME_PX && value <= MAX_FRAME_PX ? value : null;
}
