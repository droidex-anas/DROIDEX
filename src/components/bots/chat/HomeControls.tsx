// Picking what the bot runs on, the same in the welcome and in Customize.

import { useMemo, useRef, useState, type RefObject } from 'react';
import type { ProviderKind, ReasoningEffort } from '@droidex/protocol';
import { PROVIDER_MARKS } from '../../../features/providers/providerIdentity';
import { searchModels } from '../../../lib/modelSearch';
import { isReasoningEffort } from '../../../lib/reasoningEffort';
import EffortSlider from '../../effortSlider/EffortSlider';
import { CARD_SLIDER_STYLE, effortSliderLevels } from '../../effortSlider/effortSliderCard';
import { ModelIcon, resolveModelProvider, shortModelName } from '../../ModelIcon';
import { Menu } from '../../ui/Menu';
import { Picker, usePicker } from '../../ui/Picker';
import { Popover } from '../../ui/Popover';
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
  ...choices
}: ModelChoicesProps & {
  open: boolean;
  anchorRef: RefObject<HTMLButtonElement | null>;
}) {
  return (
    <Popover
      open={open}
      onClose={onClose}
      anchorRef={anchorRef}
      label="Model"
      placement="bottom-end"
      width={280}
    >
      <ModelChoices onClose={onClose} {...choices} />
    </Popover>
  );
}

interface ModelChoicesProps {
  onClose: () => void;
  home: Home;
  /** The ones to offer here. */
  models: BotModel[];
  onPick: (model: BotModel) => void;
}

/** Mounted only while the menu is open, so each opening starts on an empty search. */
function ModelChoices({ onClose, home, models, onPick }: ModelChoicesProps) {
  const [query, setQuery] = useState('');
  const shown = useMemo(() => searchModels(models, query), [models, query]);
  // The welcome offers only the models beside the current one, so it may not be here.
  const start = query
    ? 0
    : Math.max(
        0,
        shown.findIndex((model) => model === home.model),
      );
  const picker = usePicker(shown.length, start);
  return (
    <Picker state={picker}>
      <Picker.Search
        value={query}
        onChange={(event) => {
          setQuery(event.target.value);
        }}
        placeholder="Search models"
        aria-label="Search models"
      />
      <Picker.List label="Models" className="max-h-80">
        {shown.map((model, index) => (
          <Picker.Option
            key={model.id}
            index={index}
            checked={model === home.model}
            onSelect={() => {
              onClose();
              onPick(model);
            }}
          >
            <ModelMark model={model} provider={home.login.provider} />
            <Menu.Text>{shortModelName(model.displayName)}</Menu.Text>
          </Picker.Option>
        ))}
        {shown.length === 0 && <Menu.Note>No models match your search.</Menu.Note>}
      </Picker.List>
    </Picker>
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
  const levels = useMemo(() => effortSliderLevels(efforts), [efforts]);
  if (efforts.length === 0) return null;
  return (
    <div ref={card}>
      <EffortSlider
        levels={levels}
        value={effort && efforts.includes(effort) ? effort : efforts[efforts.length - 1]}
        ultracode={false}
        onCommit={(value) => {
          if (isReasoningEffort(value)) onEffort(value);
        }}
        style={CARD_SLIDER_STYLE}
        helpAnchor={card}
      />
    </div>
  );
}
