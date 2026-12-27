import { useRef, useState } from 'react';
import type { BotReaction, ReasoningEffort } from '@droidex/protocol';
import { Check, ChevronDown } from '@droidex/icons';
import { PROVIDER_LABELS } from '../../../features/providers/providerIdentity';
import { shortModelName } from '../../ModelIcon';
import { Button } from '../../ui/Button';
import { Row } from '../../ui/Row';
import type { BotModel, Home, HomeSettings } from '../accounts';
import { HomeEffort, ModelMark, ModelMenu } from '../chat/HomeControls';
import { effortName } from '../kit/BotCard';

/** More models than this read as a catalog; the rest wait behind one button. */
const FEW = 4;

/** The first few, always with the one it runs on among them. */
function atHand({ models, model }: Home): BotModel[] {
  const few = models.slice(0, FEW);
  return !model || few.includes(model) ? few : [...few.slice(0, -1), model];
}

function effortLine(effort: ReasoningEffort, { efforts }: Home): string {
  const name = effortName(effort);
  if (effort === efforts[0]) return `${name}. Quick answers, easy on your plan.`;
  if (effort === efforts[efforts.length - 1])
    return `${name}. I’ll take longer and use more of your plan.`;
  return `${name}. Feels about right.`;
}

/** The model the bot thinks with and how hard, for the agent chosen on stage. */
export function ThinksStep({
  phone,
  home,
  onHome,
  say,
}: {
  phone: boolean;
  home: Home | null;
  onHome: (home: HomeSettings) => void;
  say: (line: string, reaction?: BotReaction) => void;
}) {
  const more = useRef<HTMLButtonElement>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  if (!home) return null;

  const few = atHand(home);
  const rest = home.models.filter((model) => !few.includes(model));
  const pick = (model: BotModel) => {
    onHome({ login: home.login, modelId: model.id });
    say(`${shortModelName(model.displayName)}. New thoughts already.`, { kind: 'hop' });
  };

  if (few.length === 0) {
    const name = PROVIDER_LABELS[home.login.provider];
    return (
      <p className="pt-8 text-center text-prose text-muted">
        {name} hasn’t told me its models yet, so I’ll start on its usual one.
      </p>
    );
  }
  const effort = (
    <HomeEffort
      home={home}
      onEffort={(reasoningEffort) => {
        onHome({ login: home.login, modelId: home.model?.id, reasoningEffort });
        say(effortLine(reasoningEffort, home), { kind: 'nod' });
      }}
    />
  );
  const menu = (models: BotModel[]) => (
    <ModelMenu
      open={menuOpen}
      onClose={() => {
        setMenuOpen(false);
      }}
      anchorRef={more}
      home={home}
      models={models}
      onPick={pick}
    />
  );
  const toggleMenu = () => {
    setMenuOpen((open) => !open);
  };
  if (phone) {
    return (
      <div className="bot-welcome-card">
        <Row
          ref={more}
          label="Model"
          value={home.model ? shortModelName(home.model.displayName) : 'Its usual one'}
          trailing={<ChevronDown className="size-icon-sm shrink-0 text-muted" aria-hidden="true" />}
          aria-haspopup="dialog"
          aria-expanded={menuOpen}
          onClick={toggleMenu}
        />
        {menu(home.models)}
        <div className="px-2">{effort}</div>
      </div>
    );
  }
  return (
    <div className="flex flex-col items-center gap-6 pt-3">
      <div role="group" aria-label="Model" className="flex justify-center gap-2">
        {few.map((model) => {
          const on = model === home.model;
          return (
            <Button
              key={model.id}
              shape="round"
              icon={on ? Check : <ModelMark model={model} provider={home.login.provider} />}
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
              aria-haspopup="dialog"
              aria-expanded={menuOpen}
              onClick={toggleMenu}
            >
              {rest.length} more
            </Button>
            {menu(rest)}
          </>
        )}
      </div>
      <div className="w-72">{effort}</div>
    </div>
  );
}
