// Picking what the bot runs on, the same in the welcome and in Customize.

import { useMemo, useRef, type RefObject } from 'react';
import type { ProviderKind, ReasoningEffort } from '@droidex/protocol';
import { PROVIDER_MARKS } from '../../../features/providers/providerIdentity';
import { isReasoningEffort } from '../../../lib/reasoningEffort';
import EffortSlider from '../../effortSlider/EffortSlider';
import { CARD_SLIDER_STYLE, effortSliderLevels } from '../../effortSlider/effortSliderCard';
import { ModelIcon, resolveModelProvider, shortModelName } from '../../ModelIcon';
import { Menu } from '../../ui/Menu';
import type { BotModel, Home } from '../accounts';

/** Whose model it is, or the agent's own mark when nobody can tell. */
export function ModelMark({
  model,
  provider,
}: {
  model: BotModel | undefined;
  provider: ProviderKind;
}) {
  return (
    <ModelIcon
      provider={resolveModelProvider(
        undefined,
        model && `${model.displayName} ${model.id}`,
        PROVIDER_MARKS[provider],
      )}
      size={16}
    />
  );
}

export function ModelMenu({
  open,
  onClose,
  anchorRef,
  home,
  models,
  onPick,
}: {
  open: boolean;
  onClose: () => void;
  anchorRef: RefObject<HTMLButtonElement | null>;
  home: Home;
  /** The ones to offer here. */
  models: BotModel[];
  onPick: (model: BotModel) => void;
}) {
  return (
    <Menu
      open={open}
      onClose={onClose}
      anchorRef={anchorRef}
      label="Model"
      placement="bottom-end"
      width={280}
      className="max-h-80"
    >
      {models.map((model) => (
        <Menu.Item
          key={model.id}
          checked={model === home.model}
          onSelect={() => {
            onPick(model);
          }}
        >
          <ModelMark model={model} provider={home.login.provider} />
          <Menu.Text>{shortModelName(model.displayName)}</Menu.Text>
        </Menu.Item>
      ))}
    </Menu>
  );
}

/** The app's own effort slider, for the model the bot runs on. */
export function HomeEffort({
  home,
  onEffort,
}: {
  home: Home;
  onEffort: (effort: ReasoningEffort) => void;
}) {
  const card = useRef<HTMLDivElement>(null);
  const { efforts, effort } = home;
  const { provider } = home.login;
  const levels = useMemo(() => effortSliderLevels(efforts, provider), [efforts, provider]);
  if (efforts.length === 0) return null;
  return (
    <div ref={card}>
      <EffortSlider
        levels={levels}
        value={effort && efforts.includes(effort) ? effort : efforts[efforts.length - 1]}
        onCommit={(value) => {
          if (isReasoningEffort(value)) onEffort(value);
        }}
        style={CARD_SLIDER_STYLE}
        helpAnchor={card}
      />
    </div>
  );
}
