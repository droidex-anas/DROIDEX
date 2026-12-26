import { useEffect } from 'react';
import { Search } from '@droidex/icons';
import { Input } from './ui/Field';
import {
  childSettingsReadinessLabel,
  type ExactChildSettingsTarget,
} from '../lib/exactChildSettings';
import ModelCatalogList, { effortsFor, stepEffort, stepModel } from './ModelCatalogList';
import ModelCategoryFilter from './ModelCategoryFilter';
import useModelFilter from './useModelFilter';
import useModelPicker from './useModelPicker';

const WIDTH_PX = 380;

// The model picker for one subagent: each row carries its effort, since a
// subagent has no reasoning chip of its own.
export default function ModelSelectorPopover({
  appSessionId,
  childTarget,
}: {
  appSessionId: string | null;
  childTarget: ExactChildSettingsTarget;
}) {
  const picker = useModelPicker({ appSessionId, childTarget });
  const {
    provider,
    childMode,
    childReady,
    disabled,
    catalog,
    hasRealModels,
    showsReasoning,
    selectedRowId,
    activeModel,
    effReasoning,
    updateModel,
    updateReasoning,
  } = picker;
  const { query, setQuery, cat, setCat, catOptions, filterOpen, setFilterOpen, models } =
    useModelFilter(catalog, provider);

  // Arrow keys: ↑/↓ walk the filtered list, ←/→ step the selected model's effort.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!e.key.startsWith('Arrow') || filterOpen) return;
      // Leave ←/→ to the search caret while there is text to move through.
      const inSearch = e.target instanceof HTMLInputElement && e.target.value.length > 0;
      const horizontal = e.key === 'ArrowLeft' || e.key === 'ArrowRight';
      if (horizontal && inSearch) return;
      e.preventDefault();
      if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        if (!childReady) return;
        const next = stepModel(models, selectedRowId, e.key === 'ArrowDown');
        if (next) updateModel(next);
        return;
      }
      const efforts = effortsFor(activeModel, effReasoning);
      const next = stepEffort(efforts, effReasoning, e.key === 'ArrowRight' ? 1 : -1);
      if (next !== undefined && next !== effReasoning) updateReasoning(next);
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
    };
  }, [
    activeModel,
    childReady,
    selectedRowId,
    effReasoning,
    filterOpen,
    models,
    updateModel,
    updateReasoning,
  ]);

  return (
    <div style={{ width: WIDTH_PX }} className="flex min-h-0 max-w-full flex-1 flex-col">
      <div className="flex min-h-0 flex-1">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2 p-1.5">
          <div className="flex items-center justify-between gap-3 px-2 pt-1">
            <span className="shrink-0 text-label text-secondary">{childTarget.label}</span>
            <span className="truncate text-caption text-muted">
              {childTarget.readiness === 'ready'
                ? `${childTarget.role === 'worker' ? 'Worker' : 'Validator'} model`
                : childSettingsReadinessLabel(childTarget.readiness)}
            </span>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <div className="flex h-control-md min-w-0 flex-1 items-center gap-2 rounded-md bg-field px-2 dark:bg-bg/50">
              <Search className="size-icon-sm shrink-0 text-muted" />
              <Input
                variant="embedded"
                autoFocus
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                }}
                placeholder="Search models"
                aria-label="Search models"
              />
            </div>
            {catOptions.length > 0 && (
              <ModelCategoryFilter
                options={catOptions}
                selected={cat}
                open={filterOpen}
                onOpenChange={setFilterOpen}
                onSelect={setCat}
              />
            )}
          </div>

          <ModelCatalogList
            models={models}
            hasRealModels={hasRealModels}
            provider={provider}
            selectedModelId={selectedRowId}
            reasoning={effReasoning}
            query={query}
            onSelectModel={updateModel}
            onSelectReasoning={updateReasoning}
            disabled={disabled}
            reasoningLocked={childMode}
            showReasoning={showsReasoning}
          />
        </div>
      </div>
    </div>
  );
}
