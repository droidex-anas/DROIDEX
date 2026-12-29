import { useEffect, useRef, type ReactNode } from 'react';
import { Search } from '@droidex/icons';
import type { ModelInfo, ProviderKind, ProviderStatus } from '@droidex/protocol';
import HarnessSegments from '../features/providers/HarnessSegments';
import { modelsUnlistedReason, PROVIDER_LABELS } from '../features/providers/providerIdentity';
import ChatModelList from './ChatModelList';
import ModelCategoryFilter from './ModelCategoryFilter';
import { stepModel } from './ModelCatalogList';
import useModelFilter from './useModelFilter';
import { useViewportLayout } from '../hooks/useViewportLayout';
import { Input } from './ui/Field';
import { Menu } from './ui/Menu';

const WIDTH_PX = 320;

/**
 * The model picker a chip opens, the same for a chat, a Project's lead and a
 * new Project: the harness row while the harness can still change, then that
 * harness's models. The highlighted row is the model the chip names.
 */
export default function ModelPicker({
  provider,
  statuses,
  catalog,
  selectedModelId,
  defaultModelId,
  onSelectModel,
  onHighlightModel,
  onSelectHarness,
  harnesses,
  footer,
}: {
  provider: ProviderKind;
  statuses: ProviderStatus[];
  /** The harness's models. */
  catalog: ModelInfo[];
  selectedModelId: string | undefined;
  /** The model the harness runs when none is picked; its row says Default. */
  defaultModelId?: string | undefined;
  onSelectModel: (modelId: string) => void;
  /**
   * Moves the highlight on ↑/↓ without choosing, so only Enter or a click
   * commits. Left out, the arrows choose as they go.
   */
  onHighlightModel?: (modelId: string) => void;
  /** Offers the harness row; left out once the harness is settled. */
  onSelectHarness?: ((provider: ProviderKind) => void) | undefined;
  /** The harnesses in that row, when not all of them can do the work. */
  harnesses?: readonly ProviderKind[];
  /** Notes under the list, such as what a change does. */
  footer?: ReactNode;
}) {
  const { query, setQuery, cat, setCat, catOptions, filterOpen, setFilterOpen, models } =
    useModelFilter(catalog, provider);
  // A sheet on a phone sets the width; on touch the keyboard waits for a tap
  // on the search instead of covering the list.
  const { phone, touch } = useViewportLayout();

  // ↑/↓ walk the filtered list from the search field, and Enter chooses the
  // highlighted model when the arrows only highlight. A closed picker stays in
  // the document, inert, while it fades, and must not take the keys then.
  const rootRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!rootRef.current || rootRef.current.closest('[inert]')) return;
      if (e.defaultPrevented || filterOpen) return;
      if (e.key === 'Enter' && onHighlightModel) {
        // Enter on a button presses that button, Enter that ends a composition
        // only confirms its text, and a highlight the search hid is not chosen.
        const onButton = e.target instanceof Element && e.target.closest('button') !== null;
        const highlighted = models.find((model) => model.id === selectedModelId);
        if (onButton || e.isComposing || !highlighted || highlighted.unavailableReason) return;
        e.preventDefault();
        onSelectModel(highlighted.id);
        return;
      }
      if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
      e.preventDefault();
      const next = stepModel(models, selectedModelId, e.key === 'ArrowDown');
      if (next) (onHighlightModel ?? onSelectModel)(next);
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
    };
  }, [filterOpen, models, selectedModelId, onSelectModel, onHighlightModel]);

  return (
    <div
      ref={rootRef}
      style={phone ? undefined : { width: WIDTH_PX }}
      className="flex min-h-0 max-w-full flex-1 flex-col gap-2 p-1.5"
    >
      {onSelectHarness && (
        // A pointer pick keeps typing focus in the search field; Tab still reaches the row.
        <div
          className="flex shrink-0 flex-col"
          onMouseDown={(e) => {
            e.preventDefault();
          }}
        >
          <HarnessSegments
            provider={provider}
            statuses={statuses}
            harnesses={harnesses}
            onSelect={onSelectHarness}
          />
        </div>
      )}
      <div className="flex shrink-0 items-center gap-2">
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
      <div className="flex min-h-0 flex-col">
        <Menu.Label>{PROVIDER_LABELS[provider]} models</Menu.Label>
        <ChatModelList
          models={models}
          unlistedReason={modelsUnlistedReason(provider, catalog, statuses)}
          provider={provider}
          selectedModelId={selectedModelId}
          defaultModelId={defaultModelId}
          query={query}
          // A highlighted row is still to be chosen; a chosen one needs no repeat.
          onSelectModel={(modelId) => {
            if (onHighlightModel || modelId !== selectedModelId) onSelectModel(modelId);
          }}
        />
      </div>
      {footer && <Menu.Footer>{footer}</Menu.Footer>}
    </div>
  );
}
