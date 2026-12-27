import { useEffect, useRef } from 'react';
import type { IconComponent } from '@droidex/icons';

import {
  isSameSetting,
  splitMatches,
  type SettingsSearchGroup,
  type SettingsTab,
  type SettingsTarget,
} from '../lib/settingsSearch';
import { Row } from './ui/Row';

/** What the search found, in the settings list's own place: each page, and under it its settings. */
export function SettingsSearchResults({
  groups,
  query,
  icons,
  picked,
  onPick,
}: {
  groups: readonly SettingsSearchGroup[];
  query: string;
  icons: ReadonlyMap<SettingsTab, IconComponent>;
  picked: SettingsTarget | null;
  onPick: (target: SettingsTarget) => void;
}) {
  return groups.map(({ tab, via, settings }) => {
    const Icon = icons.get(tab);
    const row = (target: SettingsTarget, matched: string | undefined) => (
      <ResultRow
        key={target.label ?? ''}
        target={target}
        query={query}
        matched={matched}
        icon={target.label === undefined && Icon ? <Icon className="size-icon-md" /> : null}
        active={picked !== null && isSameSetting(picked, target)}
        onPick={onPick}
      />
    );
    return (
      <div key={tab} role="group" aria-label={tab}>
        {row({ tab }, via)}
        {settings.map((setting) => row({ tab, label: setting.label }, setting.via))}
      </div>
    );
  });
}

function ResultRow({
  target,
  query,
  matched,
  icon,
  active,
  onPick,
}: {
  target: SettingsTarget;
  query: string;
  /** The word that was found, when the name does not have it. */
  matched: string | undefined;
  icon: React.ReactNode;
  active: boolean;
  onPick: (target: SettingsTarget) => void;
}) {
  const ref = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (active) ref.current?.scrollIntoView({ block: 'nearest' });
  }, [active]);
  return (
    <Row
      ref={ref}
      icon={icon}
      label={splitMatches(target.label ?? target.tab, query).map(({ text, isMatch }, index) => (
        <span key={index} className={isMatch ? 'font-medium text-primary' : 'text-secondary'}>
          {text}
        </span>
      ))}
      meta={matched}
      active={active}
      aria-current={active ? 'page' : undefined}
      onClick={() => {
        onPick(target);
      }}
    />
  );
}
