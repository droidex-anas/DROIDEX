// The Claude Code model catalogue as DROIDEX model info, and the model a chat
// that pins none starts on.
import type { ModelInfo as ClaudeModelInfo, SDKMessage } from '@anthropic-ai/claude-agent-sdk';

import { reasoningValue } from '../../modelCatalog.js';
import type { ContextWindowTokens, ModelInfo, ReasoningEffort } from '@droidex/protocol';
import {
  claudeContextModel,
  claudeExtendedContextId,
  hasExtendedContext,
  withoutExtendedContext,
} from './claudeContextWindow.js';
import type { SettingsQuery } from './claudeMessages.js';

// The catalog row the CLI publishes for "whatever is recommended", rather than
// for a model of its own.
const RECOMMENDED = 'default';

// The exact versions the picker offers beside the CLI's current lineup. `[1m]`
// marks a version that runs the 1M window, which the CLI's own rows never say.
// Left out: versions the API refuses (claude-mythos-5, claude-sonnet-4-5) or
// answers with another model (claude-opus-4-1), and Sonnet 4.6's 1M window,
// which needs paid usage credits.
const VERSIONS = [
  'claude-mythos-5-2[1m]',
  'claude-mythos-5-1[1m]',
  'claude-fable-5-2[1m]',
  'claude-fable-5-1[1m]',
  'claude-fable-5[1m]',
  'claude-opus-5-6[1m]',
  'claude-opus-5-5[1m]',
  'claude-opus-5[1m]',
  'claude-opus-4-8[1m]',
  'claude-opus-4-7[1m]',
  'claude-opus-4-6[1m]',
  'claude-opus-4-5',
  'claude-sonnet-5-6[1m]',
  'claude-sonnet-5-5[1m]',
  'claude-sonnet-5[1m]',
  'claude-sonnet-4-6',
  'claude-haiku-5-5[1m]',
  'claude-haiku-4-5',
];
const DATE = /-\d{8}$/;
const LISTED_BY_DROIDEX = 'Listed by DROIDEX';

/** Asks the CLI to describe each version after its own lineup; it drops the ones it already lists. */
export const CLAUDE_MODEL_PICKER = {
  options: VERSIONS.map((model) => ({ model, description: LISTED_BY_DROIDEX })),
};

// A gateway the CLI is pointed at can add its own models (GPT, Grok) to the
// catalog under `claude-` ids. The Claude harness lists Anthropic's models only.
// Cloud ids (`us.anthropic.…`) carry no `claude-` prefix.
const ANTHROPIC_MODEL = /^claude-(?:\d+-)*(opus|sonnet|haiku|fable|mythos)\b/;

/** A CLI row named by its exact version, with `resolvedModel` spelling its 1M id when it has one. */
export interface ClaudeCatalogRow extends ClaudeModelInfo {
  alias?: string;
}

/** The CLI's rows as DROIDEX lists them: one per exact version, in the CLI's order. */
export function claudeCatalog(
  models: ClaudeModelInfo[],
  apiProvider: string | undefined,
): ClaudeCatalogRow[] {
  const extendedIds = [
    ...VERSIONS,
    ...models.flatMap((model) => [model.value, model.resolvedModel]),
  ].filter(hasExtendedContext);
  const catalog = new Map<string, ClaudeCatalogRow>();
  for (const model of models) {
    const version = withoutExtendedContext(model.resolvedModel ?? model.value);
    if (model.value === RECOMMENDED || catalog.has(version)) continue;
    if (version.startsWith('claude-') && !ANTHROPIC_MODEL.test(version)) continue;
    // A cloud names its models itself and cannot run Anthropic's own ids.
    if (apiProvider !== 'firstParty' && model.description === LISTED_BY_DROIDEX) continue;
    // A cloud's current row can carry its family in the name alone.
    const alias = [withoutExtendedContext(model.value), model.displayName.toLowerCase()].find(
      (name) => /^[a-z]+$/.test(name),
    );
    catalog.set(version, {
      ...model,
      value: version,
      resolvedModel: extendedIds.find((id) => withoutExtendedContext(id) === version) ?? version,
      ...(alias ? { alias } : {}),
    });
  }
  return [...catalog.values()];
}

/** The versions DROIDEX lists, standing in for the catalog until the CLI has answered. */
export const LISTED_VERSIONS = claudeCatalog(
  VERSIONS.map((value) => ({ value, displayName: value, description: LISTED_BY_DROIDEX })),
  'firstParty',
);

export interface ClaudeDefaultModel {
  // The catalog row the picker lists and the composer names.
  modelId: string;
  // What reaches the CLI for a chat that pins no model of its own.
  launchModelId: string;
  // Set when the CLI's own default runs that model at its extended window.
  contextWindowTokens?: ContextWindowTokens;
}

// The model a new Claude Code session starts on: the CLI's own `model` setting
// when the user configured one, otherwise the row it recommends. Either can name
// a model by alias or by wire id, and either can carry the extended-context
// suffix, which no row's id does. The suffix is therefore set aside to find the
// row the picker lists and kept for what reaches the CLI.
export function claudeDefaultModel(
  models: ClaudeModelInfo[],
  catalog: ClaudeCatalogRow[],
  configured: string | undefined,
): ClaudeDefaultModel | undefined {
  // A setting of `default` is the CLI's own word for "whatever is recommended",
  // not a model, so it resolves the same way an absent setting does.
  const wanted =
    configured === undefined || configured === RECOMMENDED
      ? models.find((model) => model.value === RECOMMENDED)?.resolvedModel
      : configured;
  if (!wanted) return undefined;
  const row = catalogRow(catalog, wanted);
  const modelId = row?.value ?? wanted;
  if (!hasExtendedContext(wanted)) return { modelId, launchModelId: modelId };
  return {
    modelId,
    launchModelId: (row && claudeExtendedContextId(row)) ?? wanted,
    contextWindowTokens: 1_000_000,
  };
}

// The catalog row a model the CLI names by alias or by wire id is listed under.
function catalogRow(catalog: ClaudeCatalogRow[], id: string): ClaudeCatalogRow | undefined {
  const named = withoutExtendedContext(id);
  return catalog.find((model) => sameVersion(model.value, named) || model.alias === named);
}

// Older models also go by a dated id: claude-haiku-4-5-20251001.
function sameVersion(id: string, other: string): boolean {
  return id.replace(DATE, '') === other.replace(DATE, '');
}

// A model the CLI reports, named the way the picker names it. An id no row
// covers is kept as it is.
export function claudeCatalogModelId(id: string, catalog: ClaudeCatalogRow[]): string {
  return catalogRow(catalog, id)?.value ?? id;
}

// The id that reaches the CLI. A chat on the default model that pins no window
// runs what the CLI's own default would, suffix included, even though the row
// the picker lists for it is the unsuffixed one.
export function claudeLaunchModel(
  modelId: string | undefined,
  window: ContextWindowTokens | undefined,
  catalog: ClaudeModelInfo[],
  defaultModel: ClaudeDefaultModel | undefined,
): string | undefined {
  const onDefault = modelId === undefined || modelId === defaultModel?.modelId;
  if (onDefault && window === undefined && defaultModel) return defaultModel.launchModelId;
  return claudeContextModel(modelId ?? defaultModel?.launchModelId, window, catalog);
}

// The rows a picker can show. A catalog entry missing its id or label cannot be
// selected or shown, so it is dropped rather than published as a blank row. A
// model the CLI gives no effort levels for — Haiku 4.5 — offers none here
// either, and its rows show no stepper.
export function claudeModelRows(
  catalog: ClaudeCatalogRow[],
  configuredEffort: ReasoningEffort | undefined,
  runsUltracode: boolean,
): ModelInfo[] {
  return catalog.flatMap((model) => providerModel(model, configuredEffort, runsUltracode));
}

/**
 * Whether this CLI runs Ultracode at whatever level a chat picks. It answers for
 * the model it is on, so an idle one is moved to a model that can: a no then means
 * workflows are turned off. A CLI too old to separate the two reports nothing.
 */
export async function cliRunsUltracode(
  probe: SettingsQuery,
  catalog: ClaudeCatalogRow[],
): Promise<boolean> {
  const capable = catalog.find(canRunUltracode);
  if (!capable) return false;
  try {
    await probe.setModel(capable.value);
    const { applied } = await probe.getSettings();
    return applied?.ultracodeAvailable ?? false;
  } catch {
    // The chats still open without Ultracode, so this must not fail the probe.
    return false;
  }
}

// Claude Code runs Ultracode only on the models that reach xhigh.
function canRunUltracode(model: ClaudeCatalogRow): boolean {
  return model.supportedEffortLevels?.includes('xhigh') ?? false;
}

function providerModel(
  model: ClaudeCatalogRow,
  configured: ReasoningEffort | undefined,
  runsUltracode: boolean,
): ModelInfo[] {
  const id = model.value.trim();
  const displayName = versionedDisplayName(model.displayName.trim(), model.description);
  if (!id || !displayName) return [];
  const efforts = (model.supportedEffortLevels ?? []).flatMap((level) => {
    const effort = reasoningValue(level);
    return effort ? [effort] : [];
  });
  return [
    {
      id,
      displayName,
      ...(model.alias ? { alias: model.alias } : {}),
      provider: 'anthropic',
      // The ceiling the window menu offers, by the one catalog-evidence rule.
      maxContextTokens: claudeExtendedContextId(model) ? 1_000_000 : 200_000,
      ...(model.supportsFastMode !== undefined ? { supportsFastMode: model.supportsFastMode } : {}),
      supportsUltracode: runsUltracode && canRunUltracode(model),
      isCustom: false,
      ...(efforts.length > 0
        ? {
            supportedReasoningEfforts: efforts,
            defaultReasoningEffort: defaultEffort(efforts, configured),
          }
        : {}),
    },
  ];
}

// The CLI labels a model by its alias ("Opus") and leads its description with
// the versioned name ("Opus 5 with 1M context · …"); the picker shows the version
// alone, since the window is a choice of its own.
function versionedDisplayName(label: string, description: string | undefined): string {
  const displayName = label.replace(/ \(1M context\)$/i, '');
  const versioned = /^\S+ \d+(?:\.\d+)*\b/.exec(description ?? '')?.[0];
  return versioned?.startsWith(`${displayName} `) ? versioned : displayName;
}

// The level a chat on this model starts on: the CLI's own configured effort
// where the model supports it, otherwise the SDK's documented model default.
function defaultEffort(
  efforts: ReasoningEffort[],
  configured: ReasoningEffort | undefined,
): ReasoningEffort {
  if (configured && efforts.includes(configured)) return configured;
  return efforts.includes('high') ? 'high' : efforts[efforts.length - 1];
}

// Plan mode can override the pinned model inside the CLI; this reports its
// choice without changing it.
export function planningModelNotice(
  message: Extract<SDKMessage, { type: 'assistant' }>,
  modelId: string | undefined,
): string | undefined {
  const model = message.message.model;
  if (
    !modelId ||
    message.parent_tool_use_id ||
    model === '<synthetic>' ||
    matchesModel(modelId, model)
  )
    return undefined;
  return `Planning on ${model}, Claude Code's plan-mode model.`;
}

function matchesModel(selected: string, actual: string): boolean {
  const model = withoutExtendedContext(selected);
  if (sameVersion(model, actual)) return true;
  // A chat opened before the catalog arrived can still run on a CLI alias.
  return !model.startsWith('claude-') && actual.startsWith(`claude-${model}-`);
}
