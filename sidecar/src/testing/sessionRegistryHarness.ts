import { sessionSummary } from './sessionSummaryFixture.js';
import type { HistoricalSession } from '../history.js';
import type { BridgeFeature, SessionSummary } from '@droidex/protocol';
import {
  SessionRegistry,
  type RegisteredSession,
  type SessionRegistryDependencies,
} from '../SessionRegistry.js';

// The canonical registry-test harness: the FakeHistory contract several suites
// hand-roll, with deep-copy persistence so tests observe exactly what the
// registry published and persisted.

export interface TestLiveSession extends RegisteredSession {
  name: string;
}

class FakeHistory {
  readonly persisted: SessionSummary[] = [];
  readonly hiddenProviderIds = new Set<string>();
  readonly trace: string[] = [];
  nextSyncError?: Error;
  nextDurabilityPending = false;
  revision?: number;
  flush?: () => Promise<void>;
  forgetSession?: (appSessionId: string) => void;
  durableSessionIds?: () => ReadonlySet<string>;
  private readonly patches = new Map<string, Partial<SessionSummary>>();

  syncSummaries(summaries: SessionSummary[]): boolean | undefined {
    const error = this.nextSyncError;
    delete this.nextSyncError;
    if (error) throw error;
    this.trace.push('persist');
    for (const summary of summaries) {
      const copy = copySummary(summary);
      this.persisted.push(copy);
      this.patches.set(summary.appSessionId, copy);
      if (summary.providerSessionId) this.patches.set(summary.providerSessionId, copy);
    }
    if (this.nextDurabilityPending) {
      this.nextDurabilityPending = false;
      return false;
    }
    return undefined;
  }

  summaryPatchesAndHidden(): {
    patches: Map<string, Partial<SessionSummary>>;
    hiddenProviderSessionIds: Set<string>;
  } {
    return {
      patches: new Map(this.patches),
      hiddenProviderSessionIds: new Set(this.hiddenProviderIds),
    };
  }

  clearPatches(): void {
    this.patches.clear();
  }
}

export interface HarnessOptions {
  ordinary?: SessionSummary[];
  missionControl?: SessionSummary[];
  loadOrdinarySessions?: SessionRegistryDependencies['loadOrdinarySessions'];
  loadMissionControlSessions?: SessionRegistryDependencies['loadMissionControlSessions'];
  projectSummary?: SessionRegistryDependencies['projectSummary'];
  now?: () => number;
  onLiveProviderReplaced?: (providerSessionId: string) => void;
}

export function createHarness(options: HarnessOptions = {}) {
  const history = new FakeHistory();
  const published: SessionSummary[] = [];
  const dependencies: SessionRegistryDependencies = {
    history,
    loadOrdinarySessions:
      options.loadOrdinarySessions ?? (() => historicalRows(options.ordinary ?? [])),
    loadMissionControlSessions:
      options.loadMissionControlSessions ?? (() => historicalRows(options.missionControl ?? [])),
    projectSummary: options.projectSummary ?? ((summary) => copySummary(summary)),
    onSummaryUpdated: (summary) => {
      history.trace.push('publish');
      published.push(copySummary(summary));
    },
    ...(options.onLiveProviderReplaced
      ? { onLiveProviderReplaced: options.onLiveProviderReplaced }
      : {}),
    now: options.now ?? (() => 100),
  };

  return {
    history,
    published,
    registry: new SessionRegistry<TestLiveSession>(dependencies),
  };
}

export function historicalRows(summaries: SessionSummary[]): HistoricalSession[] {
  return summaries.map((summary) => ({ summary, progress: [] }));
}

export function live(summary: SessionSummary): TestLiveSession {
  return { name: summary.title, summary };
}

export function summary(
  appSessionId: string,
  overrides: Partial<SessionSummary> = {},
): SessionSummary {
  return sessionSummary({
    appSessionId,
    providerSessionId: `provider-${appSessionId}`,
    cwd: '/workspace',
    workspaceKind: 'folder',
    ...overrides,
  });
}

export function copySummary(value: Readonly<SessionSummary>): SessionSummary {
  return {
    ...value,
    ...(value.compactedFromProviderSessionIds
      ? { compactedFromProviderSessionIds: [...value.compactedFromProviderSessionIds] }
      : {}),
    features: value.features.map(copyFeature),
  };
}

export function streamingStates(summaries: readonly SessionSummary[]): (boolean | undefined)[] {
  return summaries.map((value) => value.streaming);
}

function copyFeature(feature: BridgeFeature): BridgeFeature {
  return {
    ...feature,
    preconditions: [...feature.preconditions],
    expectedBehavior: [...feature.expectedBehavior],
    verificationSteps: [...feature.verificationSteps],
    ...(feature.fulfills ? { fulfills: [...feature.fulfills] } : {}),
  };
}

export function feature(id: string): BridgeFeature {
  return {
    id,
    description: 'Keep nested summary state isolated',
    status: 'pending',
    skillName: 'registry',
    preconditions: ['source-precondition'],
    expectedBehavior: ['source-behavior'],
    verificationSteps: ['source-verification'],
    fulfills: ['source-requirement'],
  };
}
