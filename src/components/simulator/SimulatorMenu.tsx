import { useRef, useState } from 'react';
import type { SimulatorInput } from '@droidex/protocol';
import { Ellipsis, Lock, Moon, Phone, RotateCcw, Sun } from '@droidex/icons';
import { Button } from '../ui/Button';
import { Menu } from '../ui/Menu';

// Four of iOS's twelve sizes: the ends, the usual one, and the first of the large ones.
const TEXT_SIZES = [
  ['Smallest', 'extra-small'],
  ['Default', 'large'],
  ['Larger', 'extra-extra-extra-large'],
  ['Largest', 'accessibility-extra-extra-extra-large'],
] as const;

/** The simulator's own buttons and settings. */
export function SimulatorMenu({
  disabled,
  deviceName,
  onPress,
  onAppearance,
  onTextSize,
  onShutDown,
}: {
  disabled: boolean;
  deviceName: string | undefined;
  onPress: (event: SimulatorInput) => void;
  onAppearance: (appearance: 'light' | 'dark') => void;
  onTextSize: (size: string) => void;
  onShutDown: () => void;
}) {
  const buttonRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        ref={buttonRef}
        variant="ghost"
        size="sm"
        icon={Ellipsis}
        aria-label="Simulator options"
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={disabled}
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
        label="Simulator options"
      >
        <Menu.Item
          icon={Phone}
          onSelect={() => {
            onPress({ type: 'button', name: 'home' });
          }}
        >
          Go to Home Screen
        </Menu.Item>
        <Menu.Item
          icon={Lock}
          onSelect={() => {
            onPress({ type: 'button', name: 'lock' });
          }}
        >
          Lock
        </Menu.Item>
        <Menu.Item
          icon={RotateCcw}
          onSelect={() => {
            onPress({ type: 'rotate', direction: 'left' });
          }}
        >
          Rotate
        </Menu.Item>
        <Menu.Label>Appearance</Menu.Label>
        <Menu.Item
          icon={Sun}
          onSelect={() => {
            onAppearance('light');
          }}
        >
          Light
        </Menu.Item>
        <Menu.Item
          icon={Moon}
          onSelect={() => {
            onAppearance('dark');
          }}
        >
          Dark
        </Menu.Item>
        <Menu.Label>Text size</Menu.Label>
        {TEXT_SIZES.map(([label, size]) => (
          <Menu.Item
            key={size}
            onSelect={() => {
              onTextSize(size);
            }}
          >
            {label}
          </Menu.Item>
        ))}
        <Menu.Footer>
          <Menu.Item onSelect={onShutDown}>Shut down {deviceName}</Menu.Item>
        </Menu.Footer>
      </Menu>
    </>
  );
}
