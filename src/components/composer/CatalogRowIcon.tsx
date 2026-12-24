import { useState } from 'react';
import {
  Automation,
  Books,
  Browser,
  ComputerUse,
  DesignCanvas,
  Terminal,
  type IconComponent,
} from '@droidex/icons';
import { ModelIcon } from '../ModelIcon';
import { PROVIDER_MARKS } from '../../features/providers/providerIdentity';
import { isAppTool } from '../../lib/appTools';
import { faviconUrl } from '../../lib/linkPresentation';
import type { SkillInfo } from '@droidex/protocol';

// Icons come from the desktop app's main process (the favicon protocol for a
// remote logo, the local-image protocol for one on disk); a renderer running
// without it has nowhere to ask.
const canLoadIcons = typeof window !== 'undefined' && 'droidex' in window;

// Icons that failed this session, so a row scrolled back into view goes straight
// to its mark instead of flashing an empty box while the request fails again.
const missingIcons = new Set<string>();

const SLOT = 'h-4 w-4 shrink-0';

/** The marks of DROIDEX's own tools, the ones they have everywhere else in the app. */
export const APP_TOOL_ICONS: Record<string, IconComponent> = {
  Computer: ComputerUse,
  Browser,
  Canvas: DesignCanvas,
  Library: Books,
  Automations: Automation,
};

/**
 * The mark a catalog row carries: the plugin's or app's own logo when the
 * harness publishes one, tinted by the brand colour it publishes with it;
 * otherwise the harness's own mark for what it owns, the skill glyph for a
 * skill, and the command glyph for a command. Never a stand-in letter tile.
 */
export function CatalogRowIcon({
  item,
  className = SLOT,
}: {
  item: SkillInfo;
  className?: string;
}) {
  const src = item.icon ? faviconUrl(item.icon) : null;
  const [missing, setMissing] = useState(
    () => !canLoadIcons || (src !== null && missingIcons.has(src)),
  );

  if (src !== null && !missing) {
    return (
      <img
        src={src}
        alt=""
        aria-hidden
        draggable={false}
        loading="lazy"
        decoding="async"
        className={`rounded-xs object-contain ${className}`}
        // The brand colour is the harness's own data, in whatever notation it
        // chose, so the tint is mixed rather than built by appending alpha hex.
        style={
          item.brandColor
            ? {
                background: `color-mix(in srgb, ${item.brandColor} 12%, transparent)`,
                boxShadow: `inset 0 0 0 1px color-mix(in srgb, ${item.brandColor} 35%, transparent)`,
              }
            : undefined
        }
        onError={() => {
          missingIcons.add(src);
          setMissing(true);
        }}
      />
    );
  }
  if (isAppTool(item)) {
    const Icon = APP_TOOL_ICONS[item.name];
    return <Icon className={className} aria-hidden />;
  }
  if (item.kind === 'command')
    return <Terminal className={`text-muted ${className}`} aria-hidden />;
  if (item.kind === 'skill')
    return (
      <span
        aria-hidden
        className={`flex items-center justify-center font-medium text-skill ${className}`}
      >
        /
      </span>
    );
  return (
    <span aria-hidden className={`flex items-center justify-center ${className}`}>
      <ModelIcon provider={PROVIDER_MARKS[item.provider]} size={14} />
    </span>
  );
}
