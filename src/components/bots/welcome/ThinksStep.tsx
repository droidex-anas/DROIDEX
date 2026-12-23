import { useRef, useState } from 'react';
import type { BotReaction, ModelInfo, ReasoningEffort } from '@droidex/protocol';
import { Check } from '@droidex/icons';
import { shortModelName } from '../../ModelIcon';
import { Button } from '../../ui/Button';
import { HomeEffort, ModelMark, ModelMenu } from '../chat/HomeControls';
import { homeSettings, type Home } from '../chat/useHome';
import { AGENT_LABELS } from '../kit/botAgents';
import { effortName } from '../kit/BotCard';
import type { BotHomeSettings } from '../kit/contract';

/** More models than this read as a catalog; the rest wait behind one button. */
const FEW = 4;

/** The first few, always with the one it runs on among them. */
function atHand({ models, model }: Home): ModelInfo[] {
  const few = models.slice(0, FEW);
  return !model || few.includes(model) ? few : [...few.slice(0, -1), model];
}

function effortLine(effort: ReasoningEffort, { provider, efforts }: Home): string {
  const name = effortName(effort, provider);
  if (effort === efforts[0]) return `${name}. Quick answers, easy on your plan.`;
  if (effort === efforts[efforts.length - 1])
    return `${name}. I’ll take longer and use more of your plan.`;
  return `${name}. Feels about right.`;
}

/** The model the bot thinks with and how hard, for the agent chosen on stage. */
export function ThinksStep({
  home,
  onHome,
  say,
}: {
  home: Home | null;
  onHome: (home: BotHomeSettings) => void;
  say: (line: string, reaction?: BotReaction) => void;
}) {
  const more = useRef<HTMLButtonElement>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  if (!home) return null;

  const few = atHand(home);
  const rest = home.models.filter((model) => !few.includes(model));
  const pick = (model: ModelInfo) => {
    onHome({ login: { provider: home.provider }, modelId: model.id });
    say(`${shortModelName(model.displayName)}. New thoughts already.`, { kind: 'hop' });
  };

  if (few.length === 0) {
    const name = AGENT_LABELS[home.provider];
    return (
      <p className="pt-8 text-center text-body-lg text-muted">
        {name} hasn’t told me its models yet, so I’ll start on its usual one.
      </p>
    );
  }
  return (
    <div className="flex flex-col items-center gap-5 pt-3">
      <div role="group" aria-label="Model" className="flex justify-center gap-2">
        {few.map((model) => {
          const on = model === home.model;
          return (
            <Button
              key={model.id}
              shape="round"
              icon={on ? Check : <ModelMark model={model} provider={home.provider} />}
              aria-pressed={on}
              labelClassName="max-w-40"
              onClick={() => {
                if (!on) pick(model);
              }}
            >
              {shortModelName(model.displayName)}
            </Button>
          );
        })}
        {rest.length > 0 && (
          <>
            <Button
              ref={more}
              variant="ghost"
              shape="round"
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              onClick={() => {
                setMenuOpen((open) => !open);
              }}
            >
              {rest.length} more
            </Button>
            <ModelMenu
              open={menuOpen}
              onClose={() => {
                setMenuOpen(false);
              }}
              anchorRef={more}
              home={home}
              models={rest}
              onPick={pick}
            />
          </>
        )}
      </div>
      <div className="w-72">
        <HomeEffort
          home={home}
          onEffort={(reasoningEffort) => {
            onHome({ ...homeSettings(home), reasoningEffort });
            say(effortLine(reasoningEffort, home), { kind: 'nod' });
          }}
        />
      </div>
    </div>
  );
}
