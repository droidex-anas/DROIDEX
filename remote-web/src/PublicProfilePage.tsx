import { useEffect, useState, type ReactNode } from 'react';
import { Check, Download, Link, ShieldCheck } from '@droidex/icons';
import type {
  PublicProfileRanking,
  PublicProfileSnapshot,
} from '../../packages/remote/src/profile';
import { Button } from '../../src/components/ui/Button';
import { StatusText } from '../../src/components/ui/StatusText';
import { pixelCreature } from '../../src/lib/pixelCreature';
import { ProfileAvatar, profileSeed } from '../../src/features/profile/ProfileAvatar';
import { ProfileActivity } from '../../src/features/profile/ProfileActivity';
import { ProfileAura } from '../../src/features/profile/ProfileAura';
import { ProfileStats } from '../../src/features/profile/ProfileStats';
import {
  agentMark,
  modelMark,
  UsageRanking,
  type RankedRow,
} from '../../src/features/profile/UsageRanking';
import { modelDisplayName } from '../../src/features/profile/modelDisplayName';
import { formatDays, formatTokens } from '../../src/features/profile/usageFormat';
import { downloadProfileCard } from '../../src/features/profile/profileCard';
import { dateFromDayKey } from '../../src/features/profile/activityCalendar';
import { GateHeader } from './GateLayout';
import './gates.css';

const GET_DROIDEX_URL = 'https://github.com/droidex-anas/droidex-releases#readme';
const COPIED_MS = 1400;
const NOTHING_USED = 'Nothing measured yet.';

export function getDroidex() {
  window.location.assign(GET_DROIDEX_URL);
}

function formatDay(day: string) {
  return dateFromDayKey(day).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

export function PublicProfilePage({ profile }: { profile: PublicProfileSnapshot }) {
  const seed = profileSeed(profile);
  const { color } = pixelCreature(seed);
  const [copied, setCopied] = useState(false);
  const [rendering, setRendering] = useState(false);
  const [error, setError] = useState('');
  const isMinimum = profile.tokensReported && !profile.tokensComplete;
  const tokens = (value: number) =>
    profile.tokensReported ? `${isMinimum ? '≥ ' : ''}${formatTokens(value)}` : 'Not reported';

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => {
      setCopied(false);
    }, COPIED_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [copied]);

  const copyLink = () => {
    void navigator.clipboard
      .writeText(`${window.location.origin}/public/${encodeURIComponent(profile.username)}`)
      .then(() => {
        setCopied(true);
        setError('');
      })
      .catch(() => {
        setError('Couldn’t copy automatically. Copy this page’s address instead.');
      });
  };
  const saveCard = async () => {
    setRendering(true);
    setError('');
    try {
      await downloadProfileCard(profile);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Couldn’t render the profile card.');
    } finally {
      setRendering(false);
    }
  };

  return (
    <div className="fixed inset-0 flex flex-col overflow-y-auto bg-bg text-primary">
      <GateHeader label="Profile">
        <Button variant="ghost" size="sm" onClick={getDroidex}>
          Get DROIDEX
        </Button>
      </GateHeader>

      <main className="remote-gate-bottom mx-auto flex w-full max-w-page-reading flex-col gap-6 px-4">
        <header className="relative flex flex-col items-center pb-2 pt-7 text-center">
          <ProfileAura seed={seed} />
          <ProfileAvatar seed={seed} size={72} />
          <h1 className="relative mt-6 max-w-full truncate text-heading text-primary">
            {profile.displayName}
          </h1>
          <p className="relative mt-1 flex max-w-full items-center gap-2 text-body text-muted">
            <span className="truncate">@{profile.username}</span>
            <StatusText icon={ShieldCheck} title="Signed on this person’s laptop">
              Verified
            </StatusText>
          </p>
          <div className="relative mt-4 flex gap-2">
            <Button variant="primary" icon={copied ? Check : Link} onClick={copyLink}>
              {copied ? 'Copied' : 'Copy link'}
            </Button>
            <Button icon={Download} loading={rendering} onClick={() => void saveCard()}>
              Save image
            </Button>
          </div>
          {error && (
            <p role="alert" className="relative mt-2 text-caption text-danger">
              {error}
            </p>
          )}
        </header>

        <ProfileStats
          stats={[
            {
              label: isMinimum ? 'Measured tokens' : 'Lifetime tokens',
              value: tokens(profile.lifetimeTokens),
            },
            { label: 'Peak day', value: tokens(profile.peakDayTokens) },
            { label: 'Chats', value: profile.sessions.toLocaleString() },
            { label: 'Longest streak', value: formatDays(profile.longestStreak) },
            { label: 'Current streak', value: formatDays(profile.currentStreak) },
          ]}
        />
        <ProfileActivity
          activity={{ days: profile.days, reported: profile.tokensReported }}
          today={profile.generatedDay}
          color={color}
          status="These agents did not report how many tokens they used."
        />
        <section aria-label="Most used" className="grid grid-cols-2 gap-6 phone:grid-cols-1">
          <UsageRanking
            title="Agents"
            color={color}
            empty={NOTHING_USED}
            rows={profile.harnesses.map((row) => rankedRow(row, row.name, agentMark(row.name)))}
          />
          <UsageRanking
            title="Models"
            color={color}
            empty={NOTHING_USED}
            rows={profile.models.map((row) =>
              rankedRow(row, modelDisplayName(row.name), modelMark(row.name)),
            )}
          />
        </section>

        <p className="pb-6 pt-2 text-center text-caption text-pretty tabular-nums text-muted">
          Published {formatDay(profile.generatedDay)}, counted since{' '}
          {formatDay(profile.trackingDay)}. Totals only, never prompts, replies, files, paths or
          costs.
          {isMinimum && ' Some agents leave token counts out, so totals marked ≥ are minimums.'}
        </p>
      </main>
    </div>
  );
}

function rankedRow(row: PublicProfileRanking, name: string, mark: ReactNode): RankedRow {
  return {
    id: row.name,
    name,
    mark,
    amount: row.sessions,
    amountText: `${row.sessions.toLocaleString()} ${row.sessions === 1 ? 'chat' : 'chats'}`,
  };
}
