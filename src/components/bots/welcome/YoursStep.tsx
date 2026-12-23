import { useEffect, useState } from 'react';
import type { BotReaction } from '@droidex/protocol';
import { STORIES } from '../chat/stories';
import { BotCard, BotCardActions, BotCardHeader } from '../kit/BotCard';
import { PullRequestCard } from '../kit/DecisionCards';
import { keptText, ShareSlider } from '../kit/ShareSlider';

const CHECKS = ['Typecheck', 'Unit tests', 'macOS build', 'Windows build'];
const CHECK_MS = 380;
const MERGE_MS = 900;

/** What the usage line means, as the bot would say it. */
function shareLine(share: number): string {
  if (share === 100) return 'Then I’ll keep going until a plan runs out.';
  return `At ${String(share)}% I stop picking up work. The rest is yours.`;
}

/** The two things that stay with you: the last press, and a share of your plans. */
export function YoursStep({
  share,
  onShare,
  say,
}: {
  share: number;
  onShare: (share: number) => void;
  say: (line: string, reaction?: BotReaction) => void;
}) {
  return (
    <div className="bot-welcome-yours">
      <PracticeMerge say={say} />
      <BotCard label="Usage">
        <BotCardHeader title="How much of your plans can I use?" />
        <div className="px-5 py-3">
          <ShareSlider
            share={share}
            onShare={(next) => {
              onShare(next);
              say(shareLine(next));
            }}
          />
        </div>
        <BotCardActions>
          <span className="flex h-control-md items-center text-title tabular-nums text-primary">
            {share}%
          </span>
          <span className="ml-auto text-body tabular-nums text-muted">{keptText(share)}</span>
        </BotCardActions>
      </BotCard>
    </div>
  );
}

/**
 * A pull request that isn't real, on the card you will really get. Its checks
 * land while you watch, and then it waits, however long, for your press.
 */
function PracticeMerge({ say }: { say: (line: string, reaction?: BotReaction) => void }) {
  const [passed, setPassed] = useState(0);
  const [state, setState] = useState<'open' | 'merging' | 'merged'>('open');
  useEffect(() => {
    if (passed === CHECKS.length) return;
    const timer = setTimeout(() => {
      setPassed(passed + 1);
    }, CHECK_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [passed]);
  useEffect(() => {
    if (state !== 'merging') return;
    const timer = setTimeout(() => {
      setState('merged');
      say('That one was practice. The real ones wait for you too.', { kind: 'hop' });
    }, MERGE_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [state, say]);
  return (
    <PullRequestCard
      pr={{
        number: 214,
        title: STORIES[0].ask,
        base: 'main',
        state: state === 'merged' ? 'merged' : 'open',
        checks: CHECKS.map((name, index) => ({
          name,
          state: index < passed ? 'passed' : 'pending',
        })),
      }}
      merging={state === 'merging'}
      onMerge={() => {
        setState('merging');
      }}
    />
  );
}
