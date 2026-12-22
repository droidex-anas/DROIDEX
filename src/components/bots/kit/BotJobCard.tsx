import { useState } from 'react';
import type { BotLook, ProviderKind } from '@droidex/protocol';
import { Card } from '../../ui/Card';
import { BotAppMark } from '../BotAppMark';
import { BotAvatar } from '../BotAvatar';
import { APP_NAMES, type BotApp } from '../chat/types';
import { HarnessMark } from './BotCard';

/** A bot that already knows a job. It looks up when you come near; pick it and make it yours. */
export function BotJobCard({
  name,
  look,
  job,
  apps,
  agents,
  onPick,
}: {
  name: string;
  look: BotLook;
  job: string;
  apps: BotApp[];
  agents: ProviderKind[];
  onPick: () => void;
}) {
  const [near, setNear] = useState(false);
  return (
    <Card className="h-full overflow-hidden">
      <button
        type="button"
        onClick={onPick}
        onPointerEnter={() => {
          setNear(true);
        }}
        onPointerLeave={() => {
          setNear(false);
        }}
        onFocus={() => {
          setNear(true);
        }}
        onBlur={() => {
          setNear(false);
        }}
        className="flex h-full w-full flex-col px-5 pb-5 pt-7 text-left transition-colors duration-quick ease-out hover:bg-elevated"
      >
        <span className="flex">
          <BotAvatar
            look={look}
            mood={near ? 'scouting' : 'idle'}
            size={56}
            cutout="var(--surface)"
            interactive
          />
        </span>
        <span className="mt-4 text-subheading text-primary">{name}</span>
        <span className="mt-1.5 text-pretty text-body-lg text-secondary">{job}</span>
        <span className="mt-auto flex items-center gap-2.5 pt-5 text-muted">
          {apps.map((app) => (
            <span key={app} role="img" aria-label={APP_NAMES[app]} title={APP_NAMES[app]}>
              <BotAppMark app={app} />
            </span>
          ))}
          <span className="ml-auto flex items-center gap-2.5">
            {agents.map((provider) => (
              <HarnessMark key={provider} provider={provider} />
            ))}
          </span>
        </span>
      </button>
    </Card>
  );
}
