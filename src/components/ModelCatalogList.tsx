import { memo, useCallback, useRef } from 'react';
import { offersReasoningEffort } from '../lib/reasoningEffort';
import { effortScale } from '../lib/persistentMode';
import { PROVIDER_MARKS } from '../features/providers/providerIdentity';
import type { ModelInfo, ProviderKind, ReasoningEffort } from '@droidex/protocol';
import {
  ModelIcon,
  DroidProxyMark,
  isDroidProxyModel,
  resolveModelProvider,
  shortModelName,
} from './ModelIcon';
import { rowFill } from './ui/Row';
import VirtualModelListbox from './VirtualModelListbox';

/** Effort levels a row exposes: the model's supported set, or its single fixed default. */
export function effortsFor(model: ModelInfo | undefined, fallback?: ReasoningEffort) {
  const supported = model?.supportedReasoningEfforts;
  if (supported?.length) return effortScale(supported);
  const effort = model?.defaultReasoningEffort ?? fallback;
  return effort === undefined ? [] : [effort];
}

function stepEffort(
  efforts: ReasoningEffort[],
  current: ReasoningEffort | undefined,
  delta: number,
): ReasoningEffort | undefined {
  if (current === undefined) return delta > 0 ? efforts[0] : efforts.at(-1);
  const idx = efforts.indexOf(current);
  const base = idx === -1 ? efforts.length - 1 : idx;
  return efforts[Math.min(efforts.length - 1, Math.max(0, base + delta))];
}

// Where an ↑/↓ step lands in the filtered list: undefined when nothing matches
// or the selection is already at that end. A model the filter hides steps onto
// the first or last visible entry.
export function stepModel(
  models: ModelInfo[],
  current: string | undefined,
  down: boolean,
): string | undefined {
  const index = models.findIndex((model) => model.id === current);
  const isAhead = (_: ModelInfo, at: number) => index === -1 || (down ? at > index : at < index);
  const ahead = models.filter(isAhead).filter((model) => !model.unavailableReason);
  return ahead.at(down ? 0 : -1)?.id;
}

/** How a model's row looks and answers the pointer. */
export function modelRowState({ unavailableReason }: ModelInfo, selected: boolean): string {
  if (unavailableReason) return 'relative cursor-not-allowed opacity-40';
  return selected ? 'relative cursor-default' : `cursor-pointer ${rowFill(false)}`;
}

type Pick = (modelId: string, effort?: ReasoningEffort) => void;

function ModelCatalogList({
  models,
  unlistedReason,
  provider,
  selectedModelId,
  reasoning,
  query,
  onSelectModel,
  onSelectReasoning,
}: {
  models: ModelInfo[];
  /** Why the harness has no models to list, when it has none. */
  unlistedReason: string | undefined;
  /** The harness these rows belong to, for effort vocabulary and unrecognized model marks. */
  provider: ProviderKind;
  selectedModelId: string | undefined;
  reasoning: ReasoningEffort | undefined;
  query: string;
  onSelectModel: (modelId: string) => void;
  onSelectReasoning: (reasoning: ReasoningEffort, modelId: string) => void;
}) {
  const latest = useRef({ selectedModelId, onSelectModel, onSelectReasoning });
  latest.current = { selectedModelId, onSelectModel, onSelectReasoning };
  const pick = useCallback<Pick>((modelId, effort) => {
    const cur = latest.current;
    if (modelId !== cur.selectedModelId) cur.onSelectModel(modelId);
    if (effort) cur.onSelectReasoning(effort, modelId);
  }, []);

  const rowProps = { pick, provider };

  return (
    <VirtualModelListbox
      models={models}
      unlistedReason={unlistedReason}
      selectedModelId={selectedModelId}
      query={query}
      renderRow={(model, selected) => (
        <ModelRow
          model={model}
          selected={selected}
          reasoning={selected ? reasoning : undefined}
          {...rowProps}
        />
      )}
    />
  );
}

export default memo(ModelCatalogList);

const ModelRow = memo(function ModelRow({
  model,
  selected,
  reasoning,
  pick,
  provider,
}: {
  model: ModelInfo;
  selected: boolean;
  /** Only set on the selected row; other rows show their model's default. */
  reasoning?: ReasoningEffort;
  pick: Pick;
  provider: ProviderKind;
}) {
  const { id, displayName: label, costTier, costSummary, unavailableReason } = model;
  // A model whose harness offers no effort for it gets no stepper, the way the
  // composer badge and the context panel already drop the pill for it.
  const offersReasoning = !unavailableReason && offersReasoningEffort(model);
  const efforts = effortsFor(model, reasoning);
  // A chat with no effort of its own runs at its model's default.
  const shown = (selected ? reasoning : undefined) ?? model.defaultReasoningEffort;
  const current = shown === undefined ? -1 : efforts.indexOf(shown);
  const canStep = efforts.length > 1;
  // The one level with a state of its own: the active row's dots and word go
  // purple and the dots pick up the shimmer.
  const ultra = selected && shown === 'ultra';

  const arrow = (delta: -1 | 1) => (
    <button
      type="button"
      tabIndex={-1}
      aria-label={delta < 0 ? 'Lower reasoning effort' : 'Raise reasoning effort'}
      disabled={!canStep}
      onClick={(e) => {
        e.stopPropagation();
        pick(id, stepEffort(efforts, shown, delta));
      }}
      className={`w-4 shrink-0 text-caption text-secondary hover:text-primary transition-opacity ${
        selected && canStep ? '' : 'opacity-0 pointer-events-none'
      }`}
    >
      {delta < 0 ? '←' : '→'}
    </button>
  );

  return (
    <div
      role="option"
      tabIndex={selected ? 0 : -1}
      aria-selected={selected}
      aria-disabled={unavailableReason !== undefined}
      // A click must not focus the row: the popover steps effort from a window
      // keydown, and the first arrow after a focusing click would otherwise
      // draw the browser's focus ring on the row.
      onMouseDown={(e) => {
        e.preventDefault();
      }}
      onClick={() => {
        if (!unavailableReason) pick(id);
      }}
      onKeyDown={(e) => {
        if (e.key !== 'Enter' && e.key !== ' ') return;
        e.preventDefault();
        if (!unavailableReason) pick(id);
      }}
      title={unavailableReason ?? label}
      className={`flex items-center gap-2.5 h-control-md rounded-md px-2 select-none focus-visible:-outline-offset-2 ${modelRowState(model, selected)}`}
    >
      <span
        className={`w-4 h-4 shrink-0 flex items-center justify-center ${selected ? '' : 'opacity-70'}`}
      >
        <ModelIcon
          provider={resolveModelProvider(model, undefined, PROVIDER_MARKS[provider])}
          size={16}
        />
      </span>
      {isDroidProxyModel(model) && (
        <span className="shrink-0 flex items-center">
          <DroidProxyMark size={13} />
        </span>
      )}
      <span className="min-w-0 flex-1 truncate text-body-strong text-primary">
        {shortModelName(label)}
      </span>
      {/* Ahead of the reasoning cluster so the effort word stays flush right. */}
      {costTier && (
        <span
          title={costSummary}
          className={`max-w-24 shrink-0 truncate text-caption ${selected ? 'text-secondary' : 'text-muted'}`}
        >
          {costTier}
        </span>
      )}
      {offersReasoning && (
        <>
          {arrow(-1)}
          <span className="flex gap-1 shrink-0">
            {efforts.map((effort, i) => {
              const filled = i <= current;
              return (
                <button
                  key={effort}
                  type="button"
                  tabIndex={-1}
                  aria-label={`${label}: ${effort}`}
                  aria-pressed={effort === shown}
                  onClick={(e) => {
                    e.stopPropagation();
                    pick(id, effort);
                  }}
                  className={`h-2.5 w-2.5 rounded-xs ${dotFill(filled, selected, ultra)}`}
                  style={{
                    transition: 'background .2s, transform .25s cubic-bezier(.34,1.56,.64,1)',
                    transitionDelay: `${String(i * 25)}ms`,
                    transform: filled && selected ? 'scale(1.08)' : undefined,
                    // Staggering the shared cycle is what makes the band travel.
                    ...(ultra ? { animationDelay: `${String(i * 130)}ms` } : {}),
                  }}
                />
              );
            })}
          </span>
          {arrow(1)}
          <span
            className={`w-16 shrink-0 text-label capitalize truncate ${effortWordTone(selected, ultra)}`}
          >
            {shown ?? 'Default'}
          </span>
        </>
      )}
    </div>
  );
});

function dotFill(filled: boolean, selected: boolean, ultra: boolean): string {
  if (!filled) return 'bg-muted/30';
  if (!selected) return 'bg-muted';
  return ultra ? 'bg-ultra effort-dot-ultra' : 'bg-accent';
}

function effortWordTone(selected: boolean, ultra: boolean): string {
  if (ultra) return 'text-ultra';
  return selected ? 'text-primary' : 'text-secondary';
}
