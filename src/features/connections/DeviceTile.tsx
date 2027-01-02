import type { ReactNode } from 'react';
import { cn } from '../../components/ui/cn';
import { MacMini } from '../scenes/Machines';

export type TileDevice = 'computer' | 'worker' | 'browser' | 'phone' | 'tablet';

/** Drawn at their own size: a big machine made small turns to mud. */
const GLYPH: Record<Exclude<TileDevice, 'worker'>, ReactNode> = {
  computer: (
    <svg width="34" height="27">
      <rect x="0.5" y="0.5" width="33" height="20.5" rx="2.6" className="device-tile-glass" />
      <rect x="2" y="2" width="30" height="17.5" rx="1.3" className="device-tile-page" />
      <rect x="2" y="2" width="8" height="17.5" rx="1" className="device-tile-side" />
      <rect x="18" y="5" width="11" height="3.4" rx="1.7" className="device-tile-line" />
      <rect x="13" y="11" width="12" height="1.4" rx="0.7" className="device-tile-line" />
      <rect x="13" y="14" width="8" height="1.4" rx="0.7" className="device-tile-line" />
      <path d="M14 21h6l.6 4h-7.2z" className="device-tile-metal" />
      <rect x="10" y="24.8" width="14" height="1.7" rx="0.85" className="device-tile-metal" />
    </svg>
  ),
  browser: (
    <svg width="38" height="24">
      <rect x="4.5" y="0.5" width="29" height="20" rx="2.2" className="device-tile-glass" />
      <rect x="6" y="2" width="26" height="17.4" rx="1" className="device-tile-page" />
      <rect x="6" y="2" width="7" height="17.4" rx="1" className="device-tile-side" />
      <rect x="19" y="5" width="10.5" height="3.2" rx="1.6" className="device-tile-line" />
      <rect x="15.5" y="11" width="11" height="1.4" rx="0.7" className="device-tile-line" />
      <path d="M0 20.7h38v.8a2 2 0 0 1-2 2H2a2 2 0 0 1-2-2z" className="device-tile-metal" />
    </svg>
  ),
  phone: (
    <svg width="16" height="31">
      <rect x="0.5" y="0.5" width="15" height="30" rx="4" className="device-tile-glass" />
      <rect x="1.8" y="1.8" width="12.4" height="27.4" rx="2.9" className="device-tile-page" />
      <rect x="6" y="8" width="6.5" height="3" rx="1.5" className="device-tile-line" />
      <rect x="3.5" y="13.5" width="8" height="1.3" rx="0.65" className="device-tile-line" />
      <rect x="3.5" y="16.3" width="5.5" height="1.3" rx="0.65" className="device-tile-line" />
    </svg>
  ),
  tablet: (
    <svg width="24" height="31">
      <rect x="0.5" y="0.5" width="23" height="30" rx="3" className="device-tile-glass" />
      <rect x="2.2" y="2.2" width="19.6" height="26.6" rx="1.6" className="device-tile-page" />
      <rect x="11" y="6" width="8" height="3" rx="1.5" className="device-tile-line" />
      <rect x="5" y="12" width="12" height="1.4" rx="0.7" className="device-tile-line" />
      <rect x="5" y="15" width="8" height="1.4" rx="0.7" className="device-tile-line" />
    </svg>
  ),
};

/** A device in a list, in daylight while it is connected and in the dark while it is not. */
export function DeviceTile({ device, isOn = true }: { device: TileDevice; isOn?: boolean }) {
  return (
    <span aria-hidden="true" className={cn('device-tile', !isOn && 'device-tile-off')}>
      {device === 'worker' ? (
        <MacMini stage={isOn ? 'linked' : 'waiting'} width={36} />
      ) : (
        GLYPH[device]
      )}
    </span>
  );
}
