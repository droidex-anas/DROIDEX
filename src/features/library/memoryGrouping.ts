import type { LibraryUserProfile, MemoryEntry } from '@droidex/protocol';
import { formatRelativeTime } from './libraryFormat';

export interface MemoryTopicGroup {
  key: string;
  title: string;
  summary: string;
  updatedAt: number;
  entries: MemoryEntry[];
}

export interface MemoryAreaGroup {
  key: string;
  kind: 'workspace' | 'team';
  title: string;
  summary: string;
  updatedAt: number;
  entries: MemoryEntry[];
  workspaceKey?: string;
  workspaceLabel?: string;
  projectId?: string;
  projectTitle?: string;
}

interface GroupedMemoryModel {
  profileSummary: string;
  profileUpdatedAt: number;
  profileEntries: MemoryEntry[];
  preferencesSummary: string;
  preferencesUpdatedAt: number;
  generalPreferenceEntries: MemoryEntry[];
  topics: MemoryTopicGroup[];
  areas: MemoryAreaGroup[];
}

function titleCaseTopic(raw: string): string {
  const cleaned = raw.trim().replace(/^#/, '').replace(/[-_]+/g, ' ');
  if (!cleaned) return 'General';
  return cleaned
    .split(/\s+/)
    .map((word) => (word.length > 0 ? word[0].toUpperCase() + word.slice(1) : ''))
    .join(' ');
}

function summarizeEntries(entries: readonly MemoryEntry[], fallback: string): string {
  if (entries.length === 0) return fallback;
  const first = entries[0].text.replace(/\s+/g, ' ').trim();
  if (entries.length === 1) return first;
  const second = entries[1].text.replace(/\s+/g, ' ').trim();
  const combined = `${first} · ${second}`;
  return combined.length > 160 ? `${combined.slice(0, 157)}…` : combined;
}

function latestTimestamp(entries: readonly MemoryEntry[], fallback: number): number {
  let latest = fallback;
  for (const item of entries) {
    if (item.updatedAt > latest) latest = item.updatedAt;
  }
  return latest;
}

export function formatMemoryUpdatedShort(timestampMs: number): string {
  if (!timestampMs || timestampMs <= 0) return 'Not set yet';
  const rel = formatRelativeTime(timestampMs);
  return rel === 'Just now' ? 'Updated just now' : `Updated ${rel}`;
}

export function formatMemoryFullDate(timestampMs: number): string {
  if (!timestampMs || timestampMs <= 0) return 'Not set yet';
  return new Date(timestampMs).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

export function buildMemorySearchIndex(memories: readonly MemoryEntry[]): Map<string, string> {
  const index = new Map<string, string>();
  for (const item of memories) {
    index.set(
      item.id,
      [
        item.text,
        item.whenCondition ?? '',
        item.projectTitle ?? '',
        item.workspaceLabel ?? '',
        ...item.topics,
      ]
        .join(' ')
        .toLowerCase(),
    );
  }
  return index;
}

export function groupBuiltMemories(
  memories: readonly MemoryEntry[],
  profile: LibraryUserProfile,
  options?: {
    includeRetired?: boolean;
    query?: string;
    searchIndex?: ReadonlyMap<string, string>;
  },
): GroupedMemoryModel {
  const includeRetired = options?.includeRetired ?? false;
  const q = (options?.query ?? '').trim().toLowerCase();
  const searchIndex = options?.searchIndex;

  const visible = memories.filter((item) => {
    if (item.status === 'retired' && !includeRetired) return false;
    if (!q) return true;
    if (searchIndex) return searchIndex.get(item.id)?.includes(q) ?? false;
    return [
      item.text,
      item.whenCondition ?? '',
      item.projectTitle ?? '',
      item.workspaceLabel ?? '',
      ...item.topics,
    ]
      .join(' ')
      .toLowerCase()
      .includes(q);
  });

  const profileEntries: MemoryEntry[] = [];
  const generalPreferenceEntries: MemoryEntry[] = [];
  const topicMap = new Map<string, MemoryEntry[]>();
  const areaMap = new Map<
    string,
    {
      kind: 'workspace' | 'team';
      title: string;
      entries: MemoryEntry[];
      workspaceKey?: string;
      workspaceLabel?: string;
      projectId?: string;
      projectTitle?: string;
    }
  >();

  for (const item of visible) {
    if (item.scope === 'workspace' || item.scope === 'team') {
      const key =
        item.scope === 'team'
          ? `team:${item.projectId ?? item.projectTitle ?? 'general'}`
          : `workspace:${item.workspaceKey ?? item.workspaceLabel ?? 'general'}`;
      const title =
        item.scope === 'team'
          ? (item.projectTitle ?? 'Team')
          : (item.workspaceLabel ?? item.workspaceKey ?? 'Workspace');
      const bucket = areaMap.get(key);
      if (bucket) {
        bucket.entries.push(item);
      } else {
        areaMap.set(key, {
          kind: item.scope,
          title,
          entries: [item],
          workspaceKey: item.workspaceKey,
          workspaceLabel: item.workspaceLabel,
          projectId: item.projectId,
          projectTitle: item.projectTitle,
        });
      }
      continue;
    }

    if (item.scope === 'profile') {
      profileEntries.push(item);
      continue;
    }

    const primaryTopic = item.topics[0]?.trim().toLowerCase();
    if (primaryTopic) {
      const list = topicMap.get(primaryTopic);
      if (list) list.push(item);
      else topicMap.set(primaryTopic, [item]);
    } else {
      generalPreferenceEntries.push(item);
    }
  }

  const topics: MemoryTopicGroup[] = Array.from(topicMap.entries())
    .map(([key, entries]) => {
      const sorted = [...entries].sort((a, b) => b.updatedAt - a.updatedAt);
      return {
        key,
        title: titleCaseTopic(key),
        summary: summarizeEntries(sorted, ''),
        updatedAt: latestTimestamp(sorted, 0),
        entries: sorted,
      };
    })
    .sort((a, b) => b.updatedAt - a.updatedAt || a.title.localeCompare(b.title));

  const areas: MemoryAreaGroup[] = Array.from(areaMap.entries())
    .map(([key, bucket]) => {
      const sorted = [...bucket.entries].sort((a, b) => b.updatedAt - a.updatedAt);
      return {
        key,
        kind: bucket.kind,
        title: bucket.title,
        summary: summarizeEntries(sorted, ''),
        updatedAt: latestTimestamp(sorted, 0),
        entries: sorted,
        workspaceKey: bucket.workspaceKey,
        workspaceLabel: bucket.workspaceLabel,
        projectId: bucket.projectId,
        projectTitle: bucket.projectTitle,
      };
    })
    .sort((a, b) => b.updatedAt - a.updatedAt || a.title.localeCompare(b.title));

  const profileBits = [
    profile.preferredName.trim(),
    profile.roleTitle.trim(),
    profile.timezone.trim(),
  ].filter(Boolean);
  const profileSummary =
    profileBits.length > 0
      ? profileBits.join(' · ')
      : summarizeEntries(profileEntries, 'Your name, role, and timezone for agents');

  const styleExcerpt = profile.workingStyle.replace(/\s+/g, ' ').trim();
  const preferencesSummary = styleExcerpt
    ? styleExcerpt.length > 150
      ? `${styleExcerpt.slice(0, 147)}…`
      : styleExcerpt
    : summarizeEntries(
        generalPreferenceEntries,
        'Working style, tone, and standing preferences across all harnesses',
      );

  return {
    profileSummary,
    profileUpdatedAt: latestTimestamp(profileEntries, profile.updatedAt),
    profileEntries: [...profileEntries].sort((a, b) => b.updatedAt - a.updatedAt),
    preferencesSummary,
    preferencesUpdatedAt: latestTimestamp(generalPreferenceEntries, profile.updatedAt),
    generalPreferenceEntries: [...generalPreferenceEntries].sort(
      (a, b) => b.updatedAt - a.updatedAt,
    ),
    topics,
    areas,
  };
}

export interface AgentMemoryChange {
  /** The entry Undo acts on: the one an agent added, or the one it retired. */
  entry: MemoryEntry;
  action: 'added' | 'replaced' | 'retired';
  replaced?: MemoryEntry;
  at: number;
}

/** Everything one agent session changed, so a busy session reads as one line. */
export interface AgentMemoryChangeGroup {
  who: string;
  at: number;
  changes: AgentMemoryChange[];
}

const AGENT_CHANGE_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

/** What agents added, replaced, or retired in the last week, newest session first. */
export function recentAgentChanges(
  memories: readonly MemoryEntry[],
  now: number,
): AgentMemoryChangeGroup[] {
  const since = now - AGENT_CHANGE_WINDOW_MS;
  const byId = new Map(memories.map((item) => [item.id, item]));
  const groups = new Map<string, AgentMemoryChangeGroup>();
  const add = (who: string, change: AgentMemoryChange) => {
    const group = groups.get(who);
    if (!group) {
      groups.set(who, { who, at: change.at, changes: [change] });
      return;
    }
    group.changes.push(change);
    group.at = Math.max(group.at, change.at);
  };
  for (const entry of memories) {
    if (entry.status === 'retired') {
      if (entry.retiredBy && entry.updatedAt >= since) {
        add(entry.retiredBy, { entry, action: 'retired', at: entry.updatedAt });
      }
      continue;
    }
    if (entry.sourceKind !== 'agent' || entry.createdAt < since) continue;
    const replaced = entry.replacesId ? byId.get(entry.replacesId) : undefined;
    add(entry.sourceLabel ?? 'Agent', {
      entry,
      action: replaced ? 'replaced' : 'added',
      ...(replaced ? { replaced } : {}),
      at: entry.createdAt,
    });
  }
  for (const group of groups.values()) group.changes.sort((a, b) => b.at - a.at);
  return [...groups.values()].sort((a, b) => b.at - a.at);
}
