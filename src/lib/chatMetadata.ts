// What the app knows about each sidebar chat beyond its session, keyed by
// appSessionId — the harness-minted session UUID — never by title, because the
// harness generates titles from the first prompt and identical prompts produce
// identical titles.
//
// The user's organization — display title, pin, nesting, archive and delete — is the
// sidecar's (ChatOrganization): this window renders the sidecar's broadcast
// and sends changes with organizeChat, so the session tools see the same
// sidebar with no window open. The window keeps its own:
// - pullRequests, the PRs discovered for the chat;
// - design, set when a design send created the chat, so it opens as a design.
//
// Everything persists in localStorage, the organization as a cache that paints
// the first frame before the sidecar answers. Payloads loaded from storage are
// sanitized: a corrupt or bloated entry degrades to an empty map instead of
// breaking the sidebar.

import {
  canonicalPrUrl,
  MAX_CHAT_TITLE_LENGTH,
  type ChatOrganization,
  type ChatOrganizationMap,
  type PrWatch,
  type SessionSummary,
} from '@droidex/protocol';
import { markdownToPlainText } from './markdownText';
import { toast } from './toast';
import { prKind } from './github';
import type { PrChecksRollup, PullRequest } from '../types/vcs';
import { getLocalStorage } from './localStorage';

export type ChatPullRequest = Pick<
  PullRequest,
  'number' | 'url' | 'title' | 'state' | 'isDraft' | 'headRefName'
> & {
  checks?: PrChecksRollup | null;
  /** When discovery first read the link as it is now: a later read that finds nothing new keeps it. */
  observedAt?: number;
};

export interface ChatMetadata extends ChatOrganization {
  pullRequests?: ChatPullRequest[];
  design?: true;
}

export type ChatMetadataMap = Record<string, ChatMetadata>;

export const CHAT_METADATA_STORAGE_KEY = 'droid-chat-metadata';
// Bounds chats tracked only for their PR links; organization and Design identity outlive it.
const MAX_TRACKED_CHATS = 1000;
const MAX_CHAT_PULL_REQUESTS = 10;

function asTimestamp(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function sanitizeMetadata(value: unknown): ChatMetadata | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  const out: ChatMetadata = {};
  if (typeof raw.displayTitle === 'string' && raw.displayTitle.trim().length > 0) {
    out.displayTitle = raw.displayTitle.trim().slice(0, MAX_CHAT_TITLE_LENGTH);
  }
  const pinnedAt = asTimestamp(raw.pinnedAt);
  const archivedAt = asTimestamp(raw.archivedAt);
  const deletedAt = asTimestamp(raw.deletedAt);
  if (pinnedAt !== undefined) out.pinnedAt = pinnedAt;
  if (archivedAt !== undefined) out.archivedAt = archivedAt;
  if (deletedAt !== undefined) out.deletedAt = deletedAt;
  if (raw.nestedUnder === null || typeof raw.nestedUnder === 'string') {
    out.nestedUnder = raw.nestedUnder;
  }
  if (raw.design === true) out.design = true;
  if (Array.isArray(raw.pullRequests)) {
    const pullRequests: ChatPullRequest[] = [];
    for (const value of raw.pullRequests) {
      const pr = sanitizePullRequest(value);
      if (pr && !pullRequests.some((other) => other.url === pr.url)) pullRequests.push(pr);
      if (pullRequests.length === MAX_CHAT_PULL_REQUESTS) break;
    }
    if (pullRequests.length > 0) out.pullRequests = pullRequests;
  }
  return Object.keys(out).length > 0 ? out : null;
}

// Only a chat tracked for nothing but its PR links can be dropped: the
// organization is the sidecar's, and Design identity is durable.
function isExpendable(meta: ChatMetadata): boolean {
  return !meta.design && organizationOf(meta) === undefined;
}

function capMetadataEntries(entries: [string, ChatMetadata][]): [string, ChatMetadata][] {
  const expendable = entries.filter(([, meta]) => isExpendable(meta));
  if (expendable.length <= MAX_TRACKED_CHATS) return entries;
  const dropped = new Set(
    expendable.slice(0, expendable.length - MAX_TRACKED_CHATS).map(([id]) => id),
  );
  return entries.filter(([id]) => !dropped.has(id));
}

function organizationOf(meta: ChatMetadata): ChatOrganization | undefined {
  const organization: ChatOrganization = {};
  if (meta.displayTitle !== undefined) organization.displayTitle = meta.displayTitle;
  if (meta.pinnedAt !== undefined) organization.pinnedAt = meta.pinnedAt;
  if (meta.archivedAt !== undefined) organization.archivedAt = meta.archivedAt;
  if (meta.deletedAt !== undefined) organization.deletedAt = meta.deletedAt;
  if (meta.nestedUnder !== undefined) organization.nestedUnder = meta.nestedUnder;
  return Object.keys(organization).length ? organization : undefined;
}

/** The organization this window holds: its cache, or what an older build saved here. */
export function chatOrganization(map: ChatMetadataMap): ChatOrganizationMap {
  const organization: ChatOrganizationMap = {};
  for (const [id, meta] of Object.entries(map)) {
    const chat = organizationOf(meta);
    if (chat) organization[id] = chat;
  }
  return organization;
}

/** The sidecar's organization in place of whatever this window held. */
export function withChatOrganization(
  map: ChatMetadataMap,
  organization: ChatOrganizationMap,
): ChatMetadataMap {
  const next: ChatMetadataMap = {};
  for (const [id, meta] of Object.entries(map)) {
    const local: ChatMetadata = {};
    if (meta.pullRequests) local.pullRequests = meta.pullRequests;
    if (meta.design) local.design = true;
    if (Object.keys(local).length) next[id] = local;
  }
  for (const [id, chat] of Object.entries(organization)) next[id] = { ...next[id], ...chat };
  return next;
}

export function loadChatMetadata(): ChatMetadataMap {
  try {
    const raw = getLocalStorage()?.getItem(CHAT_METADATA_STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return {};
    const entries: [string, ChatMetadata][] = [];
    for (const [appSessionId, value] of Object.entries(parsed)) {
      const meta = sanitizeMetadata(value);
      if (meta) entries.push([appSessionId, meta]);
    }
    // Storage order is recency; the cap drops the oldest PR-only entries.
    return Object.fromEntries(capMetadataEntries(entries));
  } catch {
    return {};
  }
}

export function saveChatMetadata(map: ChatMetadataMap): void {
  try {
    getLocalStorage()?.setItem(CHAT_METADATA_STORAGE_KEY, JSON.stringify(map));
  } catch {
    toast.error('Could not save chat organization. Check available disk space and try again.');
  }
}

// Hidden chats stay out of the normal sidebar, search, and the unread badge.
export function isChatHidden(meta: ChatMetadata | undefined): boolean {
  return meta?.archivedAt !== undefined || meta?.deletedAt !== undefined;
}

export function isDesignChat(meta: ChatMetadata | undefined): boolean {
  return meta?.design === true;
}

export function isChatPinned(meta: ChatMetadata | undefined): boolean {
  return meta?.pinnedAt !== undefined && !isChatHidden(meta);
}

// The CLI titles a session started with a skill or slash command by the raw
// invocation ("/review src", "/btw …"), which reads as chrome instead of a
// name. Present the humanized command: "Review: src", "Btw". Titles that are
// not a bare command (paths like "/already/a/path") pass through untouched.
// Display-only by design: the stored title stays raw, so nothing is ever
// rewritten in the session file or caches and the original is recoverable.
function presentSlashCommandTitle(title: string): string {
  const command = /^\/\s*([\w-]+)(?:\s+(.*))?$/.exec(title.trim());
  if (!command) return title;
  // Index access types groups as plain strings; .at() is honest about the
  // optional args group being undefined for a bare command like "/review".
  const name = command[1];
  const rawArgs = command.at(2);
  const label = name.charAt(0).toUpperCase() + name.slice(1);
  const args = rawArgs?.trim();
  return args ? `${label}: ${args}` : label;
}

// The title the UI shows: the user's override when present, else the
// harness-generated session title, with slash-command invocations humanized and
// markdown syntax stripped.
export function chatDisplayTitle(session: SessionSummary, meta: ChatMetadata | undefined): string {
  return markdownToPlainText(presentSlashCommandTitle(meta?.displayTitle ?? session.title));
}

// A chat's name until its harness writes one: the opening message's first
// sentence, cut at a word boundary so it never ends mid-word. Markdown reads as
// the words it shows, so a list number or a code fence never names a chat.
export function draftChatTitle(text: string, maxLength = 48): string {
  const opening = text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => !line.startsWith('```'))
    .map((line) => markdownToPlainText(line).replace(/\s+/g, ' '))
    .find((line) => /[\p{L}\p{N}]/u.test(line));
  if (!opening) return '';
  const sentence = opening.split(/(?<=[.!?])\s/)[0].replace(/\.$/, '');
  if (sentence.length <= maxLength) return sentence;
  const lastSpace = sentence.lastIndexOf(' ', maxLength);
  const cut = lastSpace > 0 ? sentence.slice(0, lastSpace) : sentence.slice(0, maxLength);
  return cut.replace(/[\s,;:-]+$/, '');
}

// Forks of one chat are numbered in the order they were made, so copies that
// still carry their source's name can be told apart. A fork the user renamed
// keeps its place in the count but needs no number.
export function forkNumbers(
  sessions: Readonly<Record<string, SessionSummary>>,
  metadata: ChatMetadataMap,
): Map<string, number> {
  const byId: Partial<ChatMetadataMap> = metadata;
  const forksBySource = new Map<string, { appSessionId: string; forkedAt: number }[]>();
  for (const session of Object.values(sessions)) {
    if (session.lineage?.kind !== 'fork') continue;
    const { sourceAppSessionId, forkedAt } = session.lineage;
    const forks = forksBySource.get(sourceAppSessionId) ?? [];
    forks.push({ appSessionId: session.appSessionId, forkedAt });
    forksBySource.set(sourceAppSessionId, forks);
  }
  const numbers = new Map<string, number>();
  for (const forks of forksBySource.values()) {
    // Hydration restores sessions in recency order, so ties need a stable key.
    forks.sort((a, b) => a.forkedAt - b.forkedAt || a.appSessionId.localeCompare(b.appSessionId));
    forks.forEach((fork, index) => {
      if (byId[fork.appSessionId]?.displayTitle === undefined) {
        numbers.set(fork.appSessionId, index + 1);
      }
    });
  }
  return numbers;
}

// Chats for the Pinned section: pinned and not hidden. Callers keep their
// usual recency ordering.
export function pinnedChats(
  sessions: SessionSummary[],
  metadata: ChatMetadataMap,
): SessionSummary[] {
  const byId: Partial<ChatMetadataMap> = metadata;
  return sessions.filter((session) => isChatPinned(byId[session.appSessionId]));
}

// Chats for the Archived settings view: archived but not deleted, most
// recently archived first.
export function archivedChats(
  sessions: SessionSummary[],
  metadata: ChatMetadataMap,
): { session: SessionSummary; archivedAt: number }[] {
  const byId: Partial<ChatMetadataMap> = metadata;
  const rows: { session: SessionSummary; archivedAt: number }[] = [];
  for (const session of sessions) {
    const meta = byId[session.appSessionId];
    if (meta?.archivedAt === undefined || meta.deletedAt !== undefined) continue;
    rows.push({ session, archivedAt: meta.archivedAt });
  }
  return rows.sort((a, b) => b.archivedAt - a.archivedAt);
}

// Returns null when nothing would change so the reducer can keep the current
// state (no re-render, no storage write).
export function markDesignChat(map: ChatMetadataMap, appSessionId: string): ChatMetadataMap | null {
  const byId: Partial<ChatMetadataMap> = map;
  const meta = byId[appSessionId];
  if (meta?.design) return null;
  const rest = Object.fromEntries(Object.entries(map).filter(([id]) => id !== appSessionId));
  return { ...rest, [appSessionId]: { ...meta, design: true } };
}

function sanitizePullRequest(value: unknown): ChatPullRequest | null {
  if (!value || typeof value !== 'object') return null;
  if (
    !('number' in value) ||
    typeof value.number !== 'number' ||
    !Number.isSafeInteger(value.number) ||
    value.number < 1 ||
    !('url' in value) ||
    typeof value.url !== 'string' ||
    value.url.length > 2048 ||
    !/^https?:\/\/[^\s]+\/pull\/[1-9]\d*$/.test(value.url) ||
    !('title' in value) ||
    typeof value.title !== 'string' ||
    !('state' in value) ||
    typeof value.state !== 'string' ||
    !('isDraft' in value) ||
    typeof value.isDraft !== 'boolean' ||
    !('headRefName' in value) ||
    (value.headRefName !== null && typeof value.headRefName !== 'string')
  )
    return null;
  return {
    number: value.number,
    url: value.url,
    title: value.title.slice(0, MAX_CHAT_TITLE_LENGTH),
    state: value.state.slice(0, 32),
    isDraft: value.isDraft,
    headRefName: value.headRefName?.slice(0, 256) ?? null,
    ...('checks' in value && isChecksRollup(value.checks) ? { checks: value.checks } : {}),
    ...('observedAt' in value && isTimestamp(value.observedAt)
      ? { observedAt: value.observedAt }
      : {}),
  };
}

function isTimestamp(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

// Whether two reads of a link say the same thing, whenever each was made.
function sameRead(a: ChatPullRequest, b: ChatPullRequest): boolean {
  return (
    JSON.stringify({ ...a, observedAt: undefined }) ===
    JSON.stringify({ ...b, observedAt: undefined })
  );
}

function isChecksRollup(value: unknown): value is PrChecksRollup {
  return value === 'pass' || value === 'fail' || value === 'pending';
}

// Keep previous PR links when a worktree changes branches. A fresh detection
// updates the same PR's saved status for every chat already linked to it; one
// that reads the same as the saved link changes nothing, not even its stamp,
// unless the saved link has no stamp yet.
export function linkChatsPullRequest(
  map: ChatMetadataMap,
  appSessionIds: readonly string[],
  detected: ChatPullRequest,
  activeAppSessionId: string | null = null,
): ChatMetadataMap | null {
  const pr = sanitizePullRequest(detected);
  const targets = new Set(appSessionIds.filter((id) => !isChatHidden(map[id])));
  if (!pr || targets.size === 0) return null;
  let changed = false;
  const entries: [string, ChatMetadata][] = Object.entries(map).map(([id, meta]) => {
    const links = meta.pullRequests ?? [];
    const current = links.find((link) => link.url === pr.url);
    const unchanged =
      current &&
      sameRead(current, pr) &&
      (current.observedAt !== undefined || pr.observedAt === undefined);
    if ((!targets.has(id) && !current) || unchanged) {
      return [id, meta];
    }
    changed = true;
    return [
      id,
      {
        ...meta,
        pullRequests: [pr, ...links.filter((link) => link.url !== pr.url)].slice(
          0,
          MAX_CHAT_PULL_REQUESTS,
        ),
      },
    ];
  });
  let preferenceCount = entries.filter(([, meta]) => isExpendable(meta)).length;
  for (const id of targets) {
    if (Object.hasOwn(map, id)) continue;
    if (preferenceCount >= MAX_TRACKED_CHATS) {
      // Opening a chat gives its links priority over passive discovery. Never
      // evict organization or Design identity, or churn the cache on polling.
      if (id !== activeAppSessionId) continue;
      const expendable = entries.findIndex(([, meta]) => isExpendable(meta));
      if (expendable < 0) continue;
      entries.splice(expendable, 1);
      preferenceCount -= 1;
    }
    entries.push([id, { pullRequests: [pr] }]);
    preferenceCount += 1;
    changed = true;
  }
  return changed ? Object.fromEntries(entries) : null;
}

/**
 * Writes what watches last read of their PRs to every chat linked to them. A
 * link read since then stands, though nothing reopens a merged PR. The same map
 * when they say nothing new.
 */
export function refreshPullRequestLinks(
  map: ChatMetadataMap,
  watches: readonly PrWatch[],
): ChatMetadataMap {
  const watchOn = new Map(watches.map((watch) => [watch.prUrl, watch]));
  const refresh = (link: ChatPullRequest): ChatPullRequest => {
    const watch = watchOn.get(canonicalPrUrl(link.url));
    const observedAt = watch?.lastCheckedAt;
    // Discovery saves states in lower case; the same read must not look like another.
    const state = watch?.prState?.toLowerCase();
    if (!watch || !state || observedAt === undefined || prKind(link) === 'merged') return link;
    if (state !== 'merged' && (link.observedAt ?? 0) > observedAt) return link;
    const read = {
      ...link,
      title: watch.title ?? link.title,
      state,
      isDraft: watch.isDraft ?? link.isDraft,
      checks: checksRollup(watch.checks),
      observedAt,
    };
    return sameRead(link, read) ? link : read;
  };
  const refreshed = Object.entries(map).flatMap(([id, meta]) => {
    const links = meta.pullRequests ?? [];
    const pullRequests = links.map(refresh);
    return pullRequests.some((link, index) => link !== links[index])
      ? [[id, { ...meta, pullRequests }] as const]
      : [];
  });
  return refreshed.length > 0 ? { ...map, ...Object.fromEntries(refreshed) } : map;
}

/** The checks a watch counted, as the one state a pull request's icon shows. */
export function checksRollup(checks: PrWatch['checks']): PrChecksRollup | undefined {
  if (!checks) return undefined;
  if (checks.failed > 0) return 'fail';
  if (checks.pending > 0) return 'pending';
  return checks.passed > 0 ? 'pass' : undefined;
}

export function chatMatchesPullRequest(meta: ChatMetadata | undefined, query: string): boolean {
  return (meta?.pullRequests ?? []).some((pr) => pullRequestMatchesQuery(pr, query));
}

export function pullRequestMatchesQuery(pr: ChatPullRequest, query: string): boolean {
  const term = query.trim().toLowerCase();
  const number = /^(?:pr:\s*)?#?([1-9]\d*)$/.exec(term)?.[1];
  if (number) return String(pr.number) === number;
  if (/^https?:\/\//.test(term)) return pr.url.toLowerCase() === term.replace(/\/$/, '');
  return (
    !term ||
    pr.title.toLowerCase().includes(term) ||
    pr.url.toLowerCase().includes(term) ||
    (pr.headRefName?.toLowerCase().includes(term) ?? false)
  );
}

// Every linked pull request is merged or closed.
export function linkedPrsDone(metadata: ChatMetadata | undefined): boolean {
  const links = metadata?.pullRequests ?? [];
  return (
    links.length > 0 &&
    links.every((link) => {
      const kind = prKind(link);
      return kind === 'merged' || kind === 'closed';
    })
  );
}

// The PR a chat row represents: the first still-open link, else the first.
export function linkedPr(metadata: ChatMetadata | undefined): ChatPullRequest | undefined {
  const links = metadata?.pullRequests ?? [];
  return (
    links.find((link) => {
      const kind = prKind(link);
      return kind === 'open' || kind === 'draft';
    }) ?? links[0]
  );
}
