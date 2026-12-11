// Spec §4: the chat column's tabs while its chat's canvas is on the board.
// Chat is the transcript under them; Layers and Components lay the board's
// panel over it, above the composer. The board renders the tabs into the slot
// the column offers it (boardOnScreen.ts), so its panels keep the board's own
// state. ⌥0, ⌥1 and ⌥2 go to their tab from anywhere in the column, or from the
// tab they name back to the chat, and the keyboard goes with the tab.

import { useId, type KeyboardEvent, type ReactNode } from 'react';
import { cn } from '../../components/ui/cn';
import { Tooltip } from '../../components/ui/Tooltip';
import { COLUMN_KEY_LABELS, columnTabKey, toggledColumnTab, type ColumnTab } from './boardKeys';

const TABS: { id: ColumnTab; label: string }[] = [
  { id: 'chat', label: 'Chat' },
  { id: 'layers', label: 'Layers' },
  { id: 'components', label: 'Components' },
];
const ARROW_STEPS = new Map([
  ['ArrowLeft', -1],
  ['ArrowRight', 1],
]);

export function CanvasColumnTabs({
  tab,
  onTab,
  children,
}: {
  tab: ColumnTab;
  onTab: (tab: ColumnTab) => void;
  /** The open tab's panel, shown on Layers and Components. */
  children: ReactNode;
}) {
  const id = useId();
  const tabId = (each: ColumnTab) => `${id}-${each}`;
  const panelId = `${id}-panel`;
  const show = (next: ColumnTab) => {
    onTab(next);
    document.getElementById(tabId(next))?.focus();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const chosen = columnTabKey(event);
    // A frame's name field types ⌥ digits; the components search, a combobox, does not.
    const typing =
      event.target instanceof HTMLInputElement && event.target.getAttribute('role') !== 'combobox';
    if (!chosen || typing) return;
    event.preventDefault();
    event.stopPropagation();
    // A held key auto-repeats and would toggle straight back.
    if (event.repeat) return;
    show(toggledColumnTab(tab, chosen));
  };

  // The tablist is one tab stop; the arrows step through the tabs, as WAI-ARIA tabs do.
  const onArrow = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = ARROW_STEPS.get(event.key);
    if (step === undefined) return;
    event.preventDefault();
    const index = TABS.findIndex((each) => each.id === tab);
    show(TABS[(index + step + TABS.length) % TABS.length].id);
  };

  return (
    <div onKeyDown={onKeyDown}>
      {/* Opens with the board, so the transcript eases down under it. */}
      <div className="row-open">
        <div>
          <div
            role="tablist"
            aria-label="Chat column"
            className="flex h-9 items-center gap-0.5 px-3"
            onKeyDown={onArrow}
          >
            {TABS.map(({ id: each, label }) => {
              const selected = each === tab;
              return (
                <Tooltip
                  key={each}
                  label={`${label}  ${COLUMN_KEY_LABELS[each]}`}
                  placement="bottom"
                >
                  <button
                    type="button"
                    role="tab"
                    id={tabId(each)}
                    aria-selected={selected}
                    aria-controls={selected && each !== 'chat' ? panelId : undefined}
                    tabIndex={selected ? 0 : -1}
                    className={cn(
                      'flex h-control-sm items-center rounded-md px-2.5 text-label transition-colors duration-quick',
                      selected ? 'bg-raised-hover text-primary' : 'text-muted hover:text-primary',
                    )}
                    onClick={() => {
                      onTab(each);
                    }}
                  >
                    {label}
                  </button>
                </Tooltip>
              );
            })}
          </div>
        </div>
      </div>
      {tab !== 'chat' && (
        // Over the transcript, under the tabs; the composer below stays.
        <div
          id={panelId}
          role="tabpanel"
          aria-labelledby={tabId(tab)}
          className="absolute inset-x-0 bottom-0 top-9 z-20 flex flex-col bg-bg pt-1"
        >
          {children}
        </div>
      )}
    </div>
  );
}
