import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { readDroidCliModelCatalog } from './DroidCliCatalog.js';
import { mergeModelCatalog } from './modelCatalog.js';
import type { ModelInfo } from '@droidex/protocol';

const CACHE_VERSION = 3;

interface CatalogUpdate {
  models: ModelInfo[];
  changed: boolean;
}

/**
 * The Droid model catalog. CLI help owns local and custom rows; sessions own
 * the account catalog they report, except that custom rows never leave the
 * help lane. The visible catalog is the session lane when present, otherwise
 * the help lane's built-in rows, with the current help lane's customs overlaid.
 */
export class DroidModelCatalog {
  private helpModels: ModelInfo[] | undefined;
  private sessionModels: ModelInfo[] | undefined;
  private sessionCatalogInvalidated = false;
  private cacheRead = false;

  constructor(
    private readonly droidPath: () => string,
    initialModels?: readonly ModelInfo[],
  ) {
    if (initialModels) {
      this.helpModels = mergeModelCatalog([...initialModels]);
      this.cacheRead = true;
    }
  }

  /** What is known without running the CLI: memory, then the disk cache. */
  known(): ModelInfo[] {
    this.readCacheOnce();
    return visibleCatalog(this.helpModels ?? [], this.sessionModels);
  }

  /** Re-reads `droid exec --help` and reports the visible catalog after that update. */
  async readHelp(signal?: AbortSignal): Promise<CatalogUpdate> {
    const before = this.known();
    const helpModels = mergeModelCatalog(await readDroidCliModelCatalog(this.droidPath(), signal));
    if (!sameModelCatalog(this.helpModels ?? [], helpModels)) {
      this.helpModels = helpModels;
      this.writeCache();
    }
    const models = this.known();
    return { models, changed: !sameModelCatalog(before, models) };
  }

  /** Adopts a session's account catalog. True when it changed what callers see. */
  adoptSession(
    available: readonly Record<string, unknown>[],
    options: { clearInvalidation?: boolean } = {},
  ): boolean {
    const before = this.known();
    const models = mergeModelCatalog([...available]).filter((model) => !model.isCustom);
    if (models.length === 0) return false;
    const laneChanged = !this.sessionModels || !sameModelCatalog(models, this.sessionModels);
    const wasInvalidated = this.sessionCatalogInvalidated;
    if (laneChanged) this.sessionModels = models;
    if (options.clearInvalidation === true) this.sessionCatalogInvalidated = false;
    if (laneChanged || (wasInvalidated && options.clearInvalidation === true)) this.writeCache();
    return !sameModelCatalog(before, this.known());
  }

  hasSessionCatalog(): boolean {
    this.known();
    return this.sessionModels !== undefined && this.sessionModels.length > 0;
  }

  isSessionInvalidated(): boolean {
    this.known();
    return this.sessionCatalogInvalidated;
  }

  /** Whether the account lane is absent or must be replaced after a Factory settings change. */
  needsSessionCatalog(): boolean {
    this.known();
    return this.sessionCatalogInvalidated || !this.sessionModels?.length;
  }

  // Factory settings changed; the next refresh must reopen a session rather
  // than reuse the pre-change session catalog. Existing account rows stay
  // visible until that replacement lands.
  invalidate(): void {
    this.known();
    this.sessionCatalogInvalidated = true;
    this.writeCache();
  }

  private readCacheOnce(): void {
    if (this.cacheRead) return;
    this.cacheRead = true;
    const cached = readCache(this.droidPath());
    if (!cached) return;
    if (cached.helpModels.length > 0) this.helpModels = cached.helpModels;
    if (cached.sessionModels.length > 0) this.sessionModels = cached.sessionModels;
    this.sessionCatalogInvalidated = cached.sessionInvalidated;
  }

  private writeCache(): void {
    writeCache(
      this.droidPath(),
      this.helpModels ?? [],
      this.sessionModels ?? [],
      this.sessionCatalogInvalidated,
    );
  }
}

function visibleCatalog(
  helpModels: readonly ModelInfo[],
  sessionModels: readonly ModelInfo[] | undefined,
): ModelInfo[] {
  const rows = new Map<string, ModelInfo>();
  const defaultId = helpModels.find((model) => model.isDefault && !model.isCustom)?.id;
  const accountRows = sessionModels?.length
    ? sessionModels
    : helpModels.filter((model) => !model.isCustom);
  for (const model of accountRows) {
    rows.set(model.id, model.id === defaultId ? { ...model, isDefault: true } : model);
  }
  for (const model of helpModels) if (model.isCustom) rows.set(model.id, model);
  return mergeModelCatalog([...rows.values()]);
}

function cachePath(): string {
  return join(homedir(), '.factory', 'droidex', 'model-catalog.json');
}

function readCache(
  droidPath: string,
):
  | { helpModels: ModelInfo[]; sessionModels: ModelInfo[]; sessionInvalidated: boolean }
  | undefined {
  try {
    const path = cachePath();
    if (!existsSync(path)) return undefined;
    const raw = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
    if (raw.version !== CACHE_VERSION || raw.droidPath !== droidPath) return undefined;
    const helpRecords = modelRecords(raw.helpModels);
    const sessionRecords = modelRecords(raw.sessionModels);
    if (!helpRecords || !sessionRecords) return undefined;
    return {
      helpModels: mergeModelCatalog(helpRecords),
      sessionModels: mergeModelCatalog(sessionRecords).filter((model) => !model.isCustom),
      sessionInvalidated: raw.sessionInvalidated === true,
    };
  } catch {
    return undefined;
  }
}

function modelRecords(value: unknown): Record<string, unknown>[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.filter(
    (item): item is Record<string, unknown> => typeof item === 'object' && item !== null,
  );
}

function writeCache(
  droidPath: string,
  helpModels: readonly ModelInfo[],
  sessionModels: readonly ModelInfo[],
  sessionInvalidated: boolean,
): void {
  try {
    const path = cachePath();
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(
      path,
      JSON.stringify({
        version: CACHE_VERSION,
        droidPath,
        updatedAt: Date.now(),
        helpModels,
        sessionModels,
        sessionInvalidated,
      }),
      'utf8',
    );
  } catch {
    /* the cache is best-effort */
  }
}

function sameModelCatalog(left: readonly ModelInfo[], right: readonly ModelInfo[]): boolean {
  return (
    left.length === right.length &&
    left.every((model, index) => {
      const other = right[index];
      return (
        model.id === other.id &&
        model.displayName === other.displayName &&
        model.provider === other.provider &&
        model.isCustom === other.isCustom &&
        Boolean(model.isDefault) === Boolean(other.isDefault) &&
        model.maxContextTokens === other.maxContextTokens &&
        model.defaultReasoningEffort === other.defaultReasoningEffort &&
        model.supportsFastMode === other.supportsFastMode &&
        model.costTier === other.costTier &&
        model.costSummary === other.costSummary &&
        model.unavailableReason === other.unavailableReason &&
        sameReasoningEfforts(model.supportedReasoningEfforts, other.supportedReasoningEfforts)
      );
    })
  );
}

function sameReasoningEfforts(
  left: readonly string[] | undefined,
  right: readonly string[] | undefined,
): boolean {
  if (left === undefined || right === undefined) return left === right;
  return left.length === right.length && left.every((effort, index) => effort === right[index]);
}
