import { useEffect, useRef } from 'react';
import { Search } from '@droidex/icons';
import HarnessSegments from '../features/providers/HarnessSegments';
import ChatModelList from './ChatModelList';
import ModelCategoryFilter from './ModelCategoryFilter';
import { stepModel } from './ModelCatalogList';
import useModelPicker from './useModelPicker';
import { useViewportLayout } from '../hooks/useViewportLayout';
import { Input } from './ui/Field';

const WIDTH_PX = 320;

/**
 * The composer's model picker for one chat: the harness while the chat is new,
 * then that harness's models. Effort has its own chip beside the model chip;
 * Mission Control and exact-child editors keep ModelSelectorPopover.
 */
export default function ChatModelPopover({ appSessionId }: { appSessionId: string | null }) {
  const {
    query,
    setQuery,
    cat,
    setCat,
    catOptions,
    filterOpen,
    setFilterOpen,
    provider,
    providerStatuses,
    showHarness,
    selectHarness,
    models,
    hasRealModels,
    selectedRowId,
    updateModel,
  } = useModelPicker({ appSessionId, singleAgent: true });
  // A sheet on a phone sets the width; on touch the keyboard waits for a tap
  // on the search instead of covering the list.
  const { phone, touch } = useViewportLayout();

  // ↑/↓ walk the filtered list from the search field. A closed picker stays
  // in the document, inert, while it fades, and must not take the keys then.
  const rootRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!rootRef.current || rootRef.current.closest('[inert]')) return;
      if (e.defaultPrevented || filterOpen || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) {
        return;
      }
      e.preventDefault();
      const next = stepModel(models, selectedRowId, e.key === 'ArrowDown');
      if (next) updateModel(next);
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
    };
  }, [filterOpen, models, selectedRowId, updateModel]);

  return (
    <div
      ref={rootRef}
      style={phone ? undefined : { width: WIDTH_PX }}
      className="flex min-h-0 max-w-full flex-1 flex-col gap-1.5 p-1.5"
    >
      {showHarness && (
        <HarnessSegments provider={provider} statuses={providerStatuses} onSelect={selectHarness} />
      )}
      <div className="flex shrink-0 items-center gap-1.5">
        <div className="flex h-control-md min-w-0 flex-1 items-center gap-2 rounded-md bg-field px-2 dark:bg-bg/50">
          <Search className="size-icon-sm shrink-0 text-muted" />
          <Input
            variant="embedded"
            autoFocus={!touch}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
            }}
            placeholder="Search models"
            aria-label="Search models"
          />
        </div>
        {catOptions.length > 0 && !phone && (
          <ModelCategoryFilter
            options={catOptions}
            selected={cat}
            open={filterOpen}
            onOpenChange={setFilterOpen}
            onSelect={setCat}
          />
        )}
      </div>
      <div className="px-2 pt-1 text-caption text-muted">Select model</div>
      <ChatModelList
        models={models}
        hasRealModels={hasRealModels}
        provider={provider}
        selectedModelId={selectedRowId}
        query={query}
        onSelectModel={updateModel}
      />
    </div>
  );
}
