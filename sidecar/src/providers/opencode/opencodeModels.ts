import type { SessionConfigOption } from '@agentclientprotocol/sdk/unstable';
import type { ModelInfo, ReasoningEffort } from '@droidex/protocol';

const EFFORT_ORDER: readonly ReasoningEffort[] = [
  'off',
  'none',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
  'ultra',
  'dynamic',
];
const EFFORT_SET = new Set<string>(EFFORT_ORDER);

export interface OpenCodeModelMetadata {
  maxContextTokens?: number;
  supportedReasoningEfforts?: ReasoningEffort[];
  defaultReasoningEffort?: ReasoningEffort;
  costTier?: string;
  costSummary?: string;
}

export type OpenCodeModelListing = ReadonlyMap<string, OpenCodeModelMetadata>;

export interface OpenCodeModelCatalog {
  models: ModelInfo[];
  defaultModelId?: string;
}

// `opencode models --verbose` prints one unindented provider/model header and
// one pretty-printed JSON object per row, with occasional plugin lines before
// or between rows. Anything that does not complete that shape is ignored.
export function parseOpenCodeModelListing(stdout: string): OpenCodeModelListing | undefined {
  const rows = new Map<string, OpenCodeModelMetadata>();
  let header: string | undefined;
  let block: { id: string; lines: string[] } | undefined;
  for (const line of stdout.split(/\r?\n/)) {
    if (!block) {
      if (isModelHeader(line)) {
        header = line;
        continue;
      }
      if (header && line === '{') block = { id: header, lines: [line] };
      continue;
    }
    block.lines.push(line);
    if (line !== '}') continue;
    try {
      const metadata = modelMetadata(JSON.parse(block.lines.join('\n')), block.id);
      if (metadata) rows.set(block.id, metadata);
    } catch {
      // A truncated or plugin-corrupted object is not a usable row.
    }
    header = undefined;
    block = undefined;
  }
  return rows.size > 0 ? rows : undefined;
}

export function selectValues(option: SessionConfigOption | undefined): string[] {
  if (option?.type !== 'select') return [];
  return option.options
    .flatMap((entry) => ('group' in entry ? entry.options : [entry]))
    .map((entry) => entry.value);
}

// The two-argument call is the pre-integration shape. Passing the listing
// argument opts into the catalog result that carries OpenCode's default model;
// the array overload goes away with that integration.
export function configModelCatalog(
  model: SessionConfigOption | undefined,
  effort: SessionConfigOption | undefined,
): ModelInfo[];
export function configModelCatalog(
  model: SessionConfigOption | undefined,
  effort: SessionConfigOption | undefined,
  listing: OpenCodeModelListing | undefined,
): OpenCodeModelCatalog;
export function configModelCatalog(
  model: SessionConfigOption | undefined,
  effort: SessionConfigOption | undefined,
  ...listing: [OpenCodeModelListing?]
): ModelInfo[] | OpenCodeModelCatalog {
  const catalog = buildModelCatalog(model, effort, listing[0]);
  return listing.length > 0 ? catalog : catalog.models;
}

function buildModelCatalog(
  model: SessionConfigOption | undefined,
  effort: SessionConfigOption | undefined,
  listing: OpenCodeModelListing | undefined,
): OpenCodeModelCatalog {
  if (model?.type !== 'select') return { models: [] };
  const live = {
    efforts: orderedEfforts(selectValues(effort)),
    defaultEffort: effortValue(effort?.currentValue),
  };
  const models = selectOptions(model).map((option) =>
    configModelRow(option, model.currentValue, listing?.get(option.value), live),
  );
  return {
    models,
    ...(model.currentValue ? { defaultModelId: model.currentValue } : {}),
  };
}

function configModelRow(
  option: { value: string; name: string },
  currentModelId: string,
  listed: OpenCodeModelMetadata | undefined,
  live: { efforts: ReasoningEffort[]; defaultEffort: ReasoningEffort | undefined },
): ModelInfo {
  const useLive = option.value === currentModelId && live.efforts.length > 0;
  const supportedReasoningEfforts = useLive
    ? live.efforts
    : (listed?.supportedReasoningEfforts ?? []);
  const defaultReasoningEffort = useLive ? live.defaultEffort : listed?.defaultReasoningEffort;
  const row: ModelInfo = {
    id: option.value,
    displayName: option.name,
    isCustom: false,
    supportsFastMode: false,
    isDefault: option.value === currentModelId,
  };
  if (listed?.maxContextTokens) row.maxContextTokens = listed.maxContextTokens;
  if (supportedReasoningEfforts.length > 0)
    row.supportedReasoningEfforts = supportedReasoningEfforts;
  if (defaultReasoningEffort) row.defaultReasoningEffort = defaultReasoningEffort;
  if (listed?.costTier) row.costTier = listed.costTier;
  if (listed?.costSummary) row.costSummary = listed.costSummary;
  return row;
}

function selectOptions(option: SessionConfigOption): { value: string; name: string }[] {
  if (option.type !== 'select') return [];
  return option.options.flatMap((entry) => ('group' in entry ? entry.options : [entry]));
}

function modelMetadata(value: unknown, modelId: string): OpenCodeModelMetadata | undefined {
  if (!isRecord(value)) return undefined;
  if (typeof value.providerID !== 'string' || typeof value.id !== 'string') return undefined;
  if (`${value.providerID}/${value.id}` !== modelId) return undefined;
  const variantKeys = isRecord(value.variants) ? Object.keys(value.variants) : [];
  const efforts = orderedEfforts(variantKeys);
  const defaultReasoningEffort = defaultEffort(variantKeys);
  return {
    ...(isRecord(value.limit) && positiveInteger(value.limit.context)
      ? { maxContextTokens: value.limit.context }
      : {}),
    ...(efforts.length > 0 ? { supportedReasoningEfforts: efforts } : {}),
    ...(defaultReasoningEffort ? { defaultReasoningEffort } : {}),
    ...costMetadata(value.cost),
  };
}

// OpenCode prices are USD per million input or output tokens. Zero is real
// free-tier metadata, not an absent price.
function costMetadata(value: unknown): Pick<OpenCodeModelMetadata, 'costTier' | 'costSummary'> {
  if (!isRecord(value) || !nonNegativeNumber(value.input) || !nonNegativeNumber(value.output))
    return {};
  if (value.input === 0 && value.output === 0) {
    return { costTier: 'Free', costSummary: 'No per-token charge' };
  }
  const summary = `$${String(value.input)}/M input · $${String(value.output)}/M output`;
  const tiered =
    (Array.isArray(value.tiers) && value.tiers.length > 0) || isRecord(value.experimentalOver200K);
  return {
    costTier: 'Metered',
    costSummary: tiered ? `${summary}; higher tiered rates apply` : summary,
  };
}

// OpenCode falls back to a literal `default` variant when present, otherwise
// the first variant key in the verbose listing. Custom keys are not efforts.
function defaultEffort(variantKeys: readonly string[]): ReasoningEffort | undefined {
  const key = variantKeys.includes('default') ? 'default' : variantKeys.at(0);
  return effortValue(key);
}

function orderedEfforts(values: readonly string[]): ReasoningEffort[] {
  const present = new Set(
    values.flatMap((value) => {
      const effort = effortValue(value);
      return effort ? [effort] : [];
    }),
  );
  return EFFORT_ORDER.filter((effort) => present.has(effort));
}

function effortValue(value: unknown): ReasoningEffort | undefined {
  return typeof value === 'string' && EFFORT_SET.has(value)
    ? (value as ReasoningEffort)
    : undefined;
}

function positiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function nonNegativeNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function isModelHeader(line: string): boolean {
  return line.includes('/') && !/\s/.test(line) && !line.startsWith('{') && !line.startsWith('}');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}
