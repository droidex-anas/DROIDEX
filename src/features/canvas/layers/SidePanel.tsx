// The panel at the board's left: Layers or Components under their tabs, one
// at a time. The tabs are segments, so the open one reads as chosen in either
// theme. ⌥1 and ⌥2 go to their tab from anywhere in the panel, and close it
// from the tab they name. It closes with the panel icon the board shows at its
// top left to open it again.

import { useId, type KeyboardEvent, type ReactNode } from 'react';
import { PanelLeft } from '@droidex/icons';
import { Button } from '../../../components/ui/Button';
import { Tabs } from '../../../components/ui/SegmentedControl';
import { Tooltip } from '../../../components/ui/Tooltip';
import {
  COMPONENTS_KEY_LABEL,
  LAYERS_KEY_LABEL,
  sidePanelKey,
  type SidePanelTab,
} from '../boardKeys';

const TABS: Record<SidePanelTab, { label: string; keyLabel: string }> = {
  layers: { label: 'Layers', keyLabel: LAYERS_KEY_LABEL },
  components: { label: 'Components', keyLabel: COMPONENTS_KEY_LABEL },
};
const TAB_ORDER: SidePanelTab[] = ['layers', 'components'];
const TAB_SEGMENTS = TAB_ORDER.map((each) => ({
  value: each,
  label: `${TABS[each].label}  ${TABS[each].keyLabel}`,
  text: TABS[each].label,
}));

export function SidePanel({
  tab,
  onTab,
  onClose,
  children,
}: {
  tab: SidePanelTab;
  onTab: (tab: SidePanelTab) => void;
  onClose: () => void;
  /** The open tab's panel. */
  children: ReactNode;
}) {
  const id = useId();
  const tabId = (each: SidePanelTab) => `${id}-${each}`;
  const shown = TABS[tab];

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    const chosen = sidePanelKey(event);
    // A frame's name field types ⌥ digits; the components search, a combobox, does not.
    const typing =
      event.target instanceof HTMLInputElement && event.target.getAttribute('role') !== 'combobox';
    if (!chosen || typing) return;
    event.preventDefault();
    event.stopPropagation();
    // A held key auto-repeats and would toggle straight back.
    if (event.repeat) return;
    if (chosen === tab) {
      onClose();
      return;
    }
    onTab(chosen);
    // The keyboard stays in the panel when the tab it was in goes.
    document.getElementById(tabId(chosen))?.focus();
  };

  return (
    <aside
      aria-label="Layers and components"
      className="flex h-full w-sidebar shrink-0 flex-col bg-surface"
      onKeyDown={onKeyDown}
    >
      <div className="flex shrink-0 items-center justify-between gap-2 py-2 pl-2.5 pr-2">
        <Tabs
          fill
          size="md"
          label="Side panel"
          options={TAB_SEGMENTS}
          value={tab}
          tabId={tabId}
          panelId={`${id}-panel`}
          onChange={onTab}
          tooltipPlacement="bottom"
          className="min-w-0 flex-1"
        />
        <Tooltip label={`Close  ${shown.keyLabel}`} placement="bottom" className="flex shrink-0">
          <Button
            variant="ghost"
            size="sm"
            icon={PanelLeft}
            aria-label={`Close ${shown.label.toLowerCase()}`}
            onClick={onClose}
          />
        </Tooltip>
      </div>
      <div
        id={`${id}-panel`}
        role="tabpanel"
        aria-labelledby={tabId(tab)}
        className="flex min-h-0 flex-1 flex-col"
      >
        {children}
      </div>
    </aside>
  );
}
