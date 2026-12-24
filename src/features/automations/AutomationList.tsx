import { useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import type { ModelInfo, SessionSummary, Automation, AutomationRun } from '@droidex/protocol';
import { Card } from '../../components/ui/Card';
import { AutomationRow } from './AutomationRow';
import { automationModelSelectionIssue } from './modelSelection';

/** The automations as rows that scroll with the page, mounting only what is near the window. */
export function AutomationList({
  scrollRef,
  automations,
  latestRuns,
  models,
  sessions,
  now,
  pendingDeleteId,
  onEdit,
  onToggle,
  onRun,
  onDelete,
  onOpenSession,
}: {
  /** The page's scroller. */
  scrollRef: RefObject<HTMLDivElement | null>;
  automations: Automation[];
  latestRuns: Map<string, AutomationRun>;
  models: ModelInfo[];
  sessions: Partial<Record<string, SessionSummary>>;
  now: number;
  pendingDeleteId: string | null;
  onEdit: (automation: Automation) => void;
  onToggle: (automation: Automation, enabled: boolean) => void;
  onRun: (automation: Automation) => void;
  onDelete: (automation: Automation) => void;
  onOpenSession: (appSessionId: string) => void;
}) {
  const listRef = useRef<HTMLDivElement>(null);
  const [scrollMargin, setScrollMargin] = useState(0);
  // What sits above the list can wrap or grow, which moves the list down the page.
  useLayoutEffect(() => {
    const list = listRef.current;
    const scroll = scrollRef.current;
    if (!list || !scroll?.firstElementChild) return;
    const measure = () => {
      setScrollMargin(
        list.getBoundingClientRect().top - scroll.getBoundingClientRect().top + scroll.scrollTop,
      );
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(scroll.firstElementChild);
    return () => {
      observer.disconnect();
    };
  }, [scrollRef]);
  const modelsById = useMemo(() => new Map(models.map((model) => [model.id, model])), [models]);
  const virtualizer = useVirtualizer({
    count: automations.length,
    getScrollElement: () => scrollRef.current,
    getItemKey: (index) => {
      const automation = automations.at(index);
      if (!automation) throw new Error('Automation row index is out of bounds.');
      return automation.id;
    },
    scrollMargin,
    estimateSize: () => 108,
    overscan: 3,
  });

  return (
    <Card role="list" aria-label="Automations" className="mt-4 [container-type:inline-size]">
      <div ref={listRef} className="relative" style={{ height: virtualizer.getTotalSize() }}>
        {virtualizer.getVirtualItems().map((item) => {
          const automation = automations.at(item.index);
          if (!automation) return null;
          const model = modelsById.get(automation.modelId ?? '');
          const target = automation.target;
          return (
            <div
              key={item.key}
              ref={virtualizer.measureElement}
              data-index={item.index}
              role="listitem"
              aria-posinset={item.index + 1}
              aria-setsize={automations.length}
              className="absolute inset-x-0 top-0"
              style={{ transform: `translateY(${String(item.start - scrollMargin)}px)` }}
            >
              <AutomationRow
                automation={automation}
                run={latestRuns.get(automation.id)}
                model={model}
                modelIssue={
                  target.kind === 'existing-session'
                    ? null
                    : automationModelSelectionIssue(
                        model ? [model] : [],
                        automation.modelId,
                        automation.reasoningEffort,
                      )
                }
                targetTitle={
                  target.kind === 'existing-session'
                    ? sessions[target.appSessionId]?.title
                    : undefined
                }
                now={now}
                deleteArmed={pendingDeleteId === automation.id}
                onEdit={() => {
                  onEdit(automation);
                }}
                onToggle={(enabled) => {
                  onToggle(automation, enabled);
                }}
                onRun={() => {
                  onRun(automation);
                }}
                onDelete={() => {
                  onDelete(automation);
                }}
                onOpenSession={onOpenSession}
              />
            </div>
          );
        })}
      </div>
    </Card>
  );
}
