import type { LibraryHarnessKey } from './harnessLists.js';
import type { ProviderKind } from './harnesses.js';

/** How many Library files one prompt may carry. */
export const MAX_LIBRARY_ATTACHMENTS = 50;

/** Text past this is left out of an artifact's content, which is then `truncated`. */
export const MAX_LIBRARY_TEXT_BYTES = 512 * 1024;

export type ArtifactKind = 'doc' | 'table' | 'image' | 'design' | 'file' | 'change';

export type ArtifactAuthorKind = 'user' | 'agent';

export interface ArtifactDesignLink {
  canvasId: string;
  frameId: string;
  frameName: string;
  revision?: string;
}

export interface ArtifactChangeLink {
  branch?: string;
  prUrl?: string;
  prNumber?: number;
  repoPath?: string;
  summary?: string;
}

export interface ArtifactVersionRecord {
  id: string;
  artifactId: string;
  version: number;
  sizeBytes: number;
  mimeType: string;
  previewText: string;
  note?: string;
  authorKind: ArtifactAuthorKind;
  appSessionId?: string;
  provider?: ProviderKind;
  modelId?: string;
  createdAt: number;
}

export interface ArtifactRecord {
  id: string;
  kind: ArtifactKind;
  title: string;
  mimeType: string;
  ext: string;
  sizeBytes: number;
  contentHash?: string;
  sourcePath?: string;
  authorKind: ArtifactAuthorKind;
  appSessionId?: string;
  provider?: ProviderKind;
  modelId?: string;
  projectId?: string;
  projectTitle?: string;
  threadTitle?: string;
  tags: string[];
  previewText: string;
  designLink?: ArtifactDesignLink;
  changeLink?: ArtifactChangeLink;
  versionCount: number;
  currentVersion: number;
  pinned: boolean;
  archived: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface ArtifactContentResponse {
  artifact: ArtifactRecord;
  version: number;
  versions: ArtifactVersionRecord[];
  content?: string;
  objectPath?: string;
  truncated?: boolean;
}

export type MemoryScope = 'profile' | 'preference' | 'workspace' | 'team';

export type MemoryKind = 'rule' | 'fact' | 'profile';

export type MemoryStatus = 'active' | 'retired';

export type MemorySourceKind = 'user' | 'agent' | 'import';

export interface MemoryEntry {
  id: string;
  scope: MemoryScope;
  kind: MemoryKind;
  text: string;
  whenCondition?: string;
  topics: string[];
  personal: boolean;
  status: MemoryStatus;
  workspaceKey?: string;
  workspaceLabel?: string;
  projectId?: string;
  projectTitle?: string;
  sourceKind: MemorySourceKind;
  sourceLabel?: string;
  sourceSessionId?: string;
  sourceQuote?: string;
  sourceHarness?: LibraryHarnessKey;
  /** The entry this one superseded, which was retired when it was written. */
  replacesId?: string;
  /** Set when an agent retired the entry: who, and the reason it gave. */
  retiredBy?: string;
  retiredReason?: string;
  /** The one teammate that remembers it. Without it, every chat does. */
  teammateId?: string;
  readCount: number;
  lastReadAt?: number;
  createdAt: number;
  updatedAt: number;
}

export interface PersonalAccessEntry {
  id: string;
  memoryId: string;
  memoryText: string;
  appSessionId?: string;
  sessionTitle?: string;
  provider?: ProviderKind;
  reason: string;
  accessedAt: number;
}

export interface LibraryUserProfile {
  preferredName: string;
  howToAddress: string;
  timezone: string;
  roleTitle: string;
  workingStyle: string;
  libraryOnlyHarnesses: Record<LibraryHarnessKey, boolean>;
  importCompletedAt?: number;
  updatedAt: number;
}

export type MemoryImportCategory = 'claude-memory' | 'codex-memory' | 'harness-instructions';

export interface MemoryImportSource {
  id: string;
  path: string;
  label: string;
  category: MemoryImportCategory;
  harness?: LibraryHarnessKey;
  workspaceKey?: string;
  workspaceLabel?: string;
  projectId?: string;
  projectTitle?: string;
  sizeBytes: number;
  estimatedItems: number;
  alreadyImported: boolean;
}

export interface MemoryHeaderPreview {
  text: string;
  charCount: number;
  charLimit: number;
  approxTokens: number;
  includedRuleCount: number;
  truncatedRuleCount: number;
  topicCounts: { topic: string; count: number }[];
}

/** The opt-in pass in which a chosen model merges, rewrites and retires what agents wrote. */
export interface MemoryTidyState {
  /** Start a tidy-up without being asked once `pendingCount` reaches `threshold`. */
  enabled: boolean;
  /** The harness and model a tidy-up runs on; absent means the default ones. */
  provider?: ProviderKind;
  modelId?: string;
  lastRunAt?: number;
  /** Agent-written memories added since the last tidy-up. */
  pendingCount: number;
  threshold: number;
}

/** What the learning pass did when it last read finished chats. */
export interface MemoryLearningRun {
  at: number;
  added: number;
  corrected: number;
  /** Changes left for the user to decide. */
  suggested: number;
  tokens: number;
  /** Why it learned nothing, when that was a failure. */
  error?: string;
}

/** The opt-in pass in which the memory upkeep model learns from what the user typed in finished chats. */
export interface MemoryLearningState {
  enabled: boolean;
  /** What to pick before it can run: any model, or a harness that can answer outside a chat. */
  needs?: 'model' | 'harness';
  lastRun?: MemoryLearningRun;
  today: { runs: number; tokens: number };
  runsPerDay: number;
}

/** A change to memory that waits for the user's yes. */
export interface MemorySuggestion {
  id: string;
  change: 'add' | 'correct' | 'retire';
  /** How the entry would read, or what a retired one says now. */
  text: string;
  /** The entry it would correct, or the opposite rule it would take the place of. */
  was?: string;
  /** Absent when it would apply everywhere. */
  workspaceLabel?: string;
  /** The user's own words, and the chats they typed them in. */
  said: { quote: string; appSessionId: string; chatTitle: string }[];
  createdAt: number;
}

export type ArtifactUploads = 'exclude' | 'as-files';

export type ArtifactSortBy = 'recent' | 'oldest' | 'name' | 'size';

export interface ArtifactTagCount {
  tag: string;
  count: number;
}

/** One project's folder in the Library: what it holds, and the picture on its cover. */
export interface ArtifactProjectSummary {
  /** Absent on the folder of files that belong to no project. */
  projectId?: string;
  projectTitle?: string;
  /** Its files, without changes and without what the user attached to chats. */
  count: number;
  /** Files by the type they are listed under, so attached files count as `file`. */
  kinds: Partial<Record<ArtifactKind, number>>;
  /** When its first file was saved, which orders folders the same way every time. */
  createdAt: number;
  updatedAt: number;
  /** Its newest image. */
  cover?: { artifactId: string; version: number };
}

/** Exact versioned Library artifact pinned to a single outgoing prompt. */
export interface LibraryAttachmentRef {
  artifactId: string;
  version?: number;
  title?: string;
  kind?: ArtifactKind;
  mimeType?: string;
}

export type LibraryAttachmentCheckResult =
  | {
      artifactId: string;
      version: number;
      title: string;
      filename: string;
      mimeType: string;
      sizeBytes: number;
      kind: ArtifactKind;
      ok: true;
    }
  | {
      artifactId: string;
      version?: number;
      title?: string;
      ok: false;
      reason: 'not_found' | 'version_not_found' | 'file_missing';
      message: string;
    };

export interface LibrarySnapshotCounts {
  activeFiles: number;
  archivedFiles: number;
  activeChanges: number;
  archivedChanges: number;
  activeMemories: number;
  retiredMemories: number;
}

export interface LibrarySnapshot {
  artifacts: ArtifactRecord[];
  memories: MemoryEntry[];
  personalReads: PersonalAccessEntry[];
  profile: LibraryUserProfile;
  headerPreview: MemoryHeaderPreview;
  memoryTidy: MemoryTidyState;
  /** A web client may be newer than its laptop, which then sends neither of these. */
  memoryLearning?: MemoryLearningState;
  memorySuggestions?: MemorySuggestion[];
  counts?: LibrarySnapshotCounts;
  artifactTags?: ArtifactTagCount[];
  artifactProjects?: ArtifactProjectSummary[];
}

export type MemoryBulkAction = 'delete_selected' | 'retire_selected';

export type MemoryGroupTarget =
  | { kind: 'topic'; topicKey: string }
  | {
      kind: 'area';
      scope: 'workspace' | 'team';
      workspaceKey?: string;
      workspaceLabel?: string;
      projectId?: string;
      projectTitle?: string;
    };

export type LibraryCommand =
  | {
      type: 'library.snapshot';
      requestId?: string;
      projectId?: string;
      workspaceKey?: string;
      provider?: ProviderKind;
    }
  | {
      type: 'library.artifact.search';
      requestId: string;
      query?: string;
      kind?: ArtifactKind;
      excludeKind?: ArtifactKind;
      /**
       * Files the user attached to a chat. 'exclude' leaves them out; 'as-files'
       * counts them as kind 'file', whatever they hold.
       */
      uploads?: ArtifactUploads;
      projectId?: string;
      tag?: string;
      sortBy?: ArtifactSortBy;
      limit?: number;
      includeArchived?: boolean;
    }
  | {
      type: 'library.artifact.resolve';
      requestId: string;
      attachments: LibraryAttachmentRef[];
    }
  | {
      type: 'library.artifact.read';
      requestId: string;
      id: string;
      version?: number;
    }
  | {
      type: 'library.artifact.create';
      requestId?: string;
      title: string;
      kind: ArtifactKind;
      content?: string;
      sourcePath?: string;
      mimeType?: string;
      tags?: string[];
      projectId?: string;
      projectTitle?: string;
      note?: string;
    }
  | {
      type: 'library.artifact.update';
      requestId?: string;
      id: string;
      title?: string;
      content?: string;
      tags?: string[];
      pinned?: boolean;
      archived?: boolean;
      note?: string;
      /** The version `content` was edited from; refused when a newer one is stored. */
      baseVersion?: number;
      restoreVersion?: number;
    }
  | {
      type: 'library.artifact.delete';
      requestId?: string;
      id: string;
    }
  | {
      type: 'library.memory.create';
      requestId?: string;
      scope: MemoryScope;
      kind: MemoryKind;
      text: string;
      whenCondition?: string;
      topics?: string[];
      personal?: boolean;
      workspaceKey?: string;
      workspaceLabel?: string;
      projectId?: string;
      projectTitle?: string;
    }
  | {
      type: 'library.memory.update';
      requestId?: string;
      id: string;
      text?: string;
      scope?: MemoryScope;
      kind?: MemoryKind;
      whenCondition?: string | null;
      topics?: string[];
      personal?: boolean;
      status?: MemoryStatus;
      workspaceKey?: string | null;
      workspaceLabel?: string | null;
      projectId?: string | null;
      projectTitle?: string | null;
    }
  | {
      /** Reverses an agent's change: removes what it added, restores what it replaced or retired. */
      type: 'library.memory.undoAgentChange';
      requestId?: string;
      id: string;
    }
  | {
      type: 'library.memory.tidy.configure';
      requestId?: string;
      enabled: boolean;
      provider?: ProviderKind;
      modelId?: string;
    }
  | {
      /** Starts a tidy-up chat now, on the configured model. */
      type: 'library.memory.tidy.run';
      requestId: string;
    }
  | {
      type: 'library.memory.learning.configure';
      requestId: string;
      enabled: boolean;
    }
  | {
      type: 'library.memory.suggestion.answer';
      requestId: string;
      id: string;
      accept: boolean;
    }
  | {
      type: 'library.memory.delete';
      requestId?: string;
      id: string;
    }
  | {
      type: 'library.memory.deleteGroup';
      requestId?: string;
      target: MemoryGroupTarget;
    }
  | {
      type: 'library.memory.bulkAction';
      requestId?: string;
      action: MemoryBulkAction;
      ids: string[];
    }
  | {
      type: 'library.backfill.run';
      requestId: string;
    }
  | {
      type: 'library.memory.search';
      requestId: string;
      query?: string;
      includeRetired?: boolean;
    }
  | {
      type: 'library.memory.headerPreview';
      requestId: string;
      projectId?: string;
      workspaceKey?: string;
      provider?: ProviderKind;
    }
  | {
      type: 'library.profile.update';
      requestId?: string;
      patch: Partial<Omit<LibraryUserProfile, 'updatedAt'>>;
    }
  | {
      type: 'library.import.scan';
      requestId: string;
    }
  | {
      type: 'library.import.run';
      requestId: string;
      sourcePaths: string[];
      mode: 'local' | 'agent';
      provider?: ProviderKind;
      modelId?: string;
      cwd?: string;
    }
  | {
      type: 'library.skill.install';
      requestId: string;
    };

export type LibraryEvent =
  | {
      type: 'library.snapshot';
      requestId?: string;
      snapshot: LibrarySnapshot;
    }
  | {
      type: 'library.artifact.search.result';
      requestId: string;
      artifacts: ArtifactRecord[];
    }
  | {
      type: 'library.artifact.resolve.result';
      requestId: string;
      results: LibraryAttachmentCheckResult[];
    }
  | {
      type: 'library.artifact.content';
      requestId: string;
      content: ArtifactContentResponse;
    }
  | {
      type: 'library.artifact.created';
      requestId?: string;
      artifact: ArtifactRecord;
    }
  | {
      type: 'library.memory.search.result';
      requestId: string;
      memories: MemoryEntry[];
    }
  | {
      type: 'library.memory.headerPreview.result';
      requestId: string;
      preview: MemoryHeaderPreview;
    }
  | {
      type: 'library.import.sources';
      requestId: string;
      sources: MemoryImportSource[];
      totalBytes: number;
      maxAgentBytes: number;
    }
  | {
      type: 'library.import.result';
      requestId: string;
      importedCount: number;
      skippedDuplicateCount: number;
      replacedCount: number;
      sessionId?: string;
      message?: string;
    }
  | {
      type: 'library.skill.installed';
      requestId: string;
      path: string;
      created: boolean;
    }
  | {
      type: 'library.backfill.result';
      requestId: string;
      artifactsAdded: number;
      memoriesAdded: number;
    }
  | {
      type: 'library.changed';
    }
  | {
      type: 'library.error';
      requestId?: string;
      message: string;
    };
