import type { DatabaseSync, StatementSync } from 'node:sqlite';
import { isRecord, type SessionSearchResult } from '@droidex/protocol';

import { decodeProviderSessionIdList } from './historyProviderIds.js';
import {
  buildTrigramMatchQuery,
  decodeSearchAuthor,
  decodeSearchText,
  searchHistoryMatchesSql,
  searchHistoryRowTextSql,
} from './historySearchSchema.js';
import { buildSessionSearchSnippet } from './sessionSearch.js';
import { numberValue, stringValue } from './values.js';

const MIN_FTS_QUERY_LENGTH = 3;
const MAX_RESULTS = 25;
const MAX_MATCHES_PER_SESSION = 3;

interface CanonicalSessionIdentity {
  appSessionId: string;
  updatedAt: number;
  providerCount: number;
}

interface GroupedSearchResult {
  appSessionId: string;
  updatedAt: number;
  providerCount: number;
  seenProviders: Set<string>;
  matches: SessionSearchResult['matches'];
}

interface ParsedSearchMatchHeader {
  rowId: number | bigint;
  providerSessionId: string;
  author: 'user' | 'assistant';
  ts: number;
  sessionUpdatedAt: number;
}

export class HistorySearchReader {
  private readonly searchMatches: StatementSync;
  private readonly searchMatchesSince: StatementSync;
  private readonly readRowText: StatementSync;
  private readonly identityRevision: StatementSync;
  private readonly canonicalIdentityRows: StatementSync;
  private cachedIdentityRevision = -1;
  private cachedIdentities = new Map<string, CanonicalSessionIdentity>();

  constructor(indexDb: DatabaseSync, canonicalDb: DatabaseSync) {
    this.searchMatches = indexDb.prepare(searchHistoryMatchesSql());
    this.searchMatchesSince = indexDb.prepare(searchHistoryMatchesSql({ withMinTs: true }));
    this.readRowText = indexDb.prepare(searchHistoryRowTextSql());
    this.identityRevision = canonicalDb.prepare(
      "SELECT value_json FROM settings WHERE scope = 'history.search_identity_revision'",
    );
    this.canonicalIdentityRows = canonicalDb.prepare(`
      SELECT app_session_id, provider_session_id,
             compacted_from_provider_session_ids, updated_at
      FROM app_sessions
    `);
  }

  search(
    query: string,
    isStale?: () => boolean,
    minTs?: number,
    hidden: readonly string[] = [],
  ): SessionSearchResult[] {
    const queryLower = query.trim().toLowerCase();
    if (Array.from(queryLower).length < MIN_FTS_QUERY_LENGTH || isStale?.()) return [];
    const matchQuery = buildTrigramMatchQuery(queryLower);
    if (!matchQuery) return [];
    const rows = this.matchesSince(matchQuery, minTs);
    const grouped = this.collectMatches(rows, queryLower, new Set(hidden), isStale);
    if (!grouped) return [];
    return formatSearchResults(grouped);
  }

  /** The chat a stored transcript belongs to, when DROIDEX has a record of it. */
  appSessionId(providerSessionId: string): string | undefined {
    return this.currentCanonicalIdentities().get(providerSessionId)?.appSessionId;
  }

  private matchesSince(matchQuery: string, minTs: number | undefined): Iterable<unknown> {
    return minTs !== undefined && Number.isFinite(minTs) && minTs > 0
      ? this.searchMatchesSince.iterate(matchQuery, minTs)
      : this.searchMatches.iterate(matchQuery);
  }

  private collectMatches(
    rows: Iterable<unknown>,
    queryLower: string,
    hidden: ReadonlySet<string>,
    isStale?: () => boolean,
  ): Map<string, GroupedSearchResult> | null {
    const identities = this.currentCanonicalIdentities();
    const grouped = new Map<string, GroupedSearchResult>();
    const finishedProviders = new Set<string>();
    let activeProvider: string | null = null;
    for (const rawRow of rows) {
      if (isStale?.()) return null;
      const parsed = isRecord(rawRow) ? parseSearchMatchHeader(rawRow) : null;
      if (!parsed) continue;
      if (
        shouldStopAfterProvider(
          activeProvider,
          parsed.providerSessionId,
          grouped,
          finishedProviders,
        )
      ) {
        break;
      }
      activeProvider = parsed.providerSessionId;
      if (!isHidden(parsed.providerSessionId, identities, hidden))
        this.addSearchRow(grouped, identities, parsed, queryLower);
    }
    return grouped;
  }

  private addSearchRow(
    grouped: Map<string, GroupedSearchResult>,
    identities: Map<string, CanonicalSessionIdentity>,
    parsed: ParsedSearchMatchHeader,
    queryLower: string,
  ): void {
    const identity = identities.get(parsed.providerSessionId) ?? {
      appSessionId: parsed.providerSessionId,
      updatedAt: parsed.sessionUpdatedAt,
      providerCount: 1,
    };
    const existing = grouped.get(identity.appSessionId);
    if (
      existing ? existing.matches.length >= MAX_MATCHES_PER_SESSION : grouped.size >= MAX_RESULTS
    ) {
      return;
    }
    const textRow = this.readRowText.get(parsed.rowId);
    const text = decodeSearchText(isRecord(textRow) ? textRow.text : undefined);
    const snippet = text === undefined ? null : buildSessionSearchSnippet(text, queryLower);
    if (snippet === null) return;
    const result = existing ?? {
      appSessionId: identity.appSessionId,
      updatedAt: identity.updatedAt,
      providerCount: identity.providerCount,
      seenProviders: new Set<string>(),
      matches: [],
    };
    result.seenProviders.add(parsed.providerSessionId);
    result.matches.push({ snippet, author: parsed.author, ts: parsed.ts });
    grouped.set(identity.appSessionId, result);
  }

  private currentCanonicalIdentities(): Map<string, CanonicalSessionIdentity> {
    const revision = nonNegativeSafeIntegerValue(this.identityRevision.get()?.value_json);
    if (revision === this.cachedIdentityRevision) return this.cachedIdentities;
    const identities = new Map<string, CanonicalSessionIdentity>();
    for (const raw of this.canonicalIdentityRows.all()) {
      indexCanonicalIdentity(identities, raw);
    }
    this.cachedIdentityRevision = revision;
    this.cachedIdentities = identities;
    return identities;
  }
}

/** A session ordinary search leaves out, such as a Bot chat, by its provider or app id. */
function isHidden(
  providerSessionId: string,
  identities: Map<string, CanonicalSessionIdentity>,
  hidden: ReadonlySet<string>,
): boolean {
  const appSessionId = identities.get(providerSessionId)?.appSessionId ?? providerSessionId;
  return hidden.has(providerSessionId) || hidden.has(appSessionId);
}

function shouldStopAfterProvider(
  activeProvider: string | null,
  nextProvider: string,
  grouped: Map<string, GroupedSearchResult>,
  finishedProviders: Set<string>,
): boolean {
  if (activeProvider === null || nextProvider === activeProvider) return false;
  finishedProviders.add(activeProvider);
  return grouped.size >= MAX_RESULTS && allGroupedComplete(grouped, finishedProviders);
}

function allGroupedComplete(
  grouped: Map<string, GroupedSearchResult>,
  finishedProviders: Set<string>,
): boolean {
  for (const result of grouped.values()) {
    if (result.matches.length >= MAX_MATCHES_PER_SESSION) continue;
    if (result.seenProviders.size < result.providerCount) return false;
    for (const providerId of result.seenProviders) {
      if (!finishedProviders.has(providerId)) return false;
    }
  }
  return true;
}

function formatSearchResults(grouped: Map<string, GroupedSearchResult>): SessionSearchResult[] {
  return [...grouped.values()]
    .sort(
      (left, right) =>
        right.updatedAt - left.updatedAt || left.appSessionId.localeCompare(right.appSessionId),
    )
    .slice(0, MAX_RESULTS)
    .map(({ appSessionId, matches }) => ({
      appSessionId,
      matches: matches.sort((left, right) => right.ts - left.ts),
    }));
}

function parseSearchMatchHeader(row: Record<string, unknown>): ParsedSearchMatchHeader | null {
  const rowId = row.row_id;
  if (typeof rowId !== 'number' && typeof rowId !== 'bigint') return null;
  const providerSessionId = stringValue(row.provider_session_id);
  const author = decodeSearchAuthor(row.author);
  const ts = numberValue(row.ts);
  if (!providerSessionId || !author || ts === undefined) return null;
  return {
    rowId,
    providerSessionId,
    author,
    ts,
    sessionUpdatedAt: numberValue(row.session_updated_at) ?? 0,
  };
}

function indexCanonicalIdentity(
  identities: Map<string, CanonicalSessionIdentity>,
  raw: Record<string, unknown>,
): void {
  const appSessionId = stringValue(raw.app_session_id);
  if (!appSessionId) return;
  const providerSessionId = stringValue(raw.provider_session_id);
  const aliases = safeProviderAliases(raw.compacted_from_provider_session_ids);
  const providerIds = new Set<string>([
    ...(providerSessionId ? [providerSessionId] : []),
    ...aliases,
  ]);
  const identity: CanonicalSessionIdentity = {
    appSessionId,
    updatedAt: numberValue(raw.updated_at) ?? 0,
    providerCount: Math.max(1, providerIds.size),
  };
  identities.set(appSessionId, identity);
  for (const id of providerIds) {
    identities.set(id, identity);
  }
}

function safeProviderAliases(raw: unknown): string[] {
  try {
    return decodeProviderSessionIdList(raw);
  } catch {
    return [];
  }
}

function nonNegativeSafeIntegerValue(value: unknown): number {
  const parsed = typeof value === 'string' ? Number(value) : value;
  return typeof parsed === 'number' && Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : 0;
}
