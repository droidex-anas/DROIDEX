export const SIDEBAR_CONTENT_SEARCH_MIN_QUERY = 3;

export type SidebarSearchNoticeKind = 'unavailable' | 'indexing' | 'empty' | 'pending';

export function sidebarSearchNotice(input: {
  queryLength: number;
  pending: boolean;
  searchUnavailable: boolean;
  indexingIncomplete: boolean;
  entryCount: number;
}): SidebarSearchNoticeKind | null {
  if (input.searchUnavailable && input.queryLength >= SIDEBAR_CONTENT_SEARCH_MIN_QUERY) {
    return 'unavailable';
  }
  if (input.pending && input.entryCount === 0) {
    return 'pending';
  }
  if (input.indexingIncomplete && input.queryLength >= SIDEBAR_CONTENT_SEARCH_MIN_QUERY) {
    return 'indexing';
  }
  if (input.entryCount === 0) {
    return 'empty';
  }
  return null;
}
