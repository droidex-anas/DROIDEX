// Light or dark: which of a kit's two token sets the dialog and the picker show.

import { Moon, Sun } from '@droidex/icons';
import { Button } from '../../components/ui/Button';
import { SegmentedControl } from '../../components/ui/SegmentedControl';
import { Tooltip } from '../../components/ui/Tooltip';

export type PreviewMode = 'light' | 'dark';

const MODES = [
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
] as const;

export function PreviewModeToggle({
  mode,
  onChange,
}: {
  mode: PreviewMode;
  onChange: (mode: PreviewMode) => void;
}) {
  return (
    <SegmentedControl
      label="Preview mode"
      options={MODES}
      value={mode}
      onChange={onChange}
      className="ml-auto"
    />
  );
}

/** The toggle as one icon button: it names and shows the mode it switches to. */
export function PreviewModeButton({
  mode,
  onChange,
}: {
  mode: PreviewMode;
  onChange: (mode: PreviewMode) => void;
}) {
  const other = mode === 'light' ? 'dark' : 'light';
  const label = `Preview in ${other}`;
  return (
    <Tooltip label={label} placement="bottom">
      <Button
        variant="ghost"
        size="sm"
        icon={other === 'dark' ? Moon : Sun}
        aria-label={label}
        onClick={() => {
          onChange(other);
        }}
      />
    </Tooltip>
  );
}
