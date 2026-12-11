export type PrDetailTab = 'summary' | 'changes';

// `key` is the digit that switches to the view from anywhere in the pane.
export const PR_DETAIL_TABS: { id: PrDetailTab; label: string; key: string }[] = [
  { id: 'summary', label: 'Summary', key: '1' },
  { id: 'changes', label: 'Changes', key: '2' },
];

export function prDetailTabId(tab: PrDetailTab): string {
  return `pull-request-${tab}-tab`;
}

export function prDetailTabPanelId(tab: PrDetailTab): string {
  return `pull-request-${tab}-tabpanel`;
}
