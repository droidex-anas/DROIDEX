import { execFile } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { wrapDroidInvocation } from './Environment.js';
import { reasoningValue } from './modelCatalog.js';
import type { ModelInfo, ReasoningEffort } from '@droidex/protocol';
import { childEnv } from './childEnv.js';

const execFileAsync = promisify(execFile);
const HELP_TIMEOUT_MS = 15_000;

type Section = 'available' | 'custom' | 'details' | null;

export async function readDroidCliModelCatalog(
  droidPath: string,
  signal?: AbortSignal,
): Promise<ModelInfo[]> {
  // Route a Windows .cmd/.bat shim through cmd.exe; execFile can't run it directly.
  const { execPath, execArgs, windowsVerbatimArguments } = wrapDroidInvocation(droidPath, [
    'exec',
    '--help',
  ]);
  const { stdout } = await execFileAsync(execPath, execArgs, {
    maxBuffer: 1024 * 1024,
    timeout: HELP_TIMEOUT_MS,
    signal,
    env: childEnv(),
    windowsVerbatimArguments,
  });
  return parseDroidExecHelp(stdout);
}

function parseDroidExecHelp(help: string): ModelInfo[] {
  const models = new Map<string, ModelInfo>();
  const idsByDisplayName = new Map<string, string[]>();
  let section: Section = null;

  for (const line of help.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed === 'Available Models:') {
      section = 'available';
      continue;
    }
    if (trimmed === 'Custom Models:') {
      section = 'custom';
      continue;
    }
    if (trimmed === 'Model details:') {
      section = 'details';
      continue;
    }
    if (trimmed === 'Authentication:') break;
    if (!trimmed) continue;

    if (section === 'available' || section === 'custom') {
      const parsed = parseModelLine(line, section === 'custom');
      if (!parsed) continue;
      models.set(parsed.id, parsed);
      const names = idsByDisplayName.get(parsed.displayName) ?? [];
      names.push(parsed.id);
      idsByDisplayName.set(parsed.displayName, names);
      continue;
    }

    if (section === 'details') {
      const detail = parseDetailLine(trimmed);
      if (!detail) continue;
      const ids = idsByDisplayName.get(detail.displayName) ?? [];
      for (const id of ids) {
        const model = models.get(id);
        if (!model) continue;
        models.set(id, {
          ...model,
          supportedReasoningEfforts: detail.supportedReasoningEfforts,
          defaultReasoningEffort: detail.defaultReasoningEffort,
        });
      }
    }
  }

  return enrichCustomModelReasoning([...models.values()]);
}

function parseModelLine(line: string, isCustom: boolean): ModelInfo | null {
  const match = /^\s{2,}(\S+)\s{2,}(.+?)\s*$/.exec(line);
  if (!match) return null;
  const id = match[1];
  const isDefault = /\s+\(default\)$/.test(match[2]);
  const displayName = stripDefaultSuffix(match[2]);
  return {
    id,
    displayName,
    provider: providerFor(id, displayName, isCustom),
    isCustom,
    isDefault,
  };
}

function parseDetailLine(
  line: string,
): Pick<ModelInfo, 'displayName' | 'supportedReasoningEfforts' | 'defaultReasoningEffort'> | null {
  const match =
    /^-\s+(.+?):\s+supports reasoning:\s+(\w+);\s+supported:\s+\[([^\]]*)\];\s+default:\s+(\S+)/.exec(
      line,
    );
  if (!match) return null;
  const displayName = match[1].trim();
  // A model without reasoning still lists "[none]; default: none", which is no
  // level to choose or show.
  if (match[2] === 'No') return { displayName, supportedReasoningEfforts: [] };
  return {
    displayName,
    supportedReasoningEfforts: match[3]
      .split(',')
      .map((value) => reasoningValue(value.trim()))
      .filter((value): value is ReasoningEffort => Boolean(value)),
    defaultReasoningEffort: reasoningValue(match[4]),
  };
}

function stripDefaultSuffix(value: string): string {
  return value.replace(/\s+\(default\)$/, '').trim();
}

function providerFor(id: string, displayName: string, isCustom: boolean): string {
  const hay = `${id} ${displayName}`.toLowerCase();
  if (isCustom) return 'custom';
  if (
    hay.includes('claude') ||
    hay.includes('opus') ||
    hay.includes('sonnet') ||
    hay.includes('haiku')
  )
    return 'anthropic';
  if (hay.includes('gpt') || hay.includes('codex')) return 'openai';
  if (hay.includes('gemini')) return 'google';
  if (hay.includes('grok')) return 'xai';
  return 'factory';
}

function enrichCustomModelReasoning(models: ModelInfo[]): ModelInfo[] {
  const baseById = new Map(
    models.filter((model) => !model.isCustom).map((model) => [model.id, model]),
  );
  const customBaseById = readCustomModelBaseIds();
  return models.map((model) => {
    if (!model.isCustom || model.supportedReasoningEfforts?.length) return model;
    const baseId = customBaseById.get(model.id);
    const base = baseId ? baseById.get(baseId) : undefined;
    if (!base) return model;
    return {
      ...model,
      supportedReasoningEfforts: base.supportedReasoningEfforts,
      defaultReasoningEffort: base.defaultReasoningEffort,
    };
  });
}

function readCustomModelBaseIds(): Map<string, string> {
  const map = new Map<string, string>();
  try {
    const path = join(homedir(), '.factory', 'settings.json');
    if (!existsSync(path)) return map;
    const settings = JSON.parse(readFileSync(path, 'utf8')) as { customModels?: unknown[] };
    if (!Array.isArray(settings.customModels)) return map;
    for (const item of settings.customModels) {
      if (!item || typeof item !== 'object') continue;
      const record = item as Record<string, unknown>;
      if (typeof record.id === 'string' && typeof record.model === 'string')
        map.set(record.id, record.model);
    }
  } catch {
    return map;
  }
  return map;
}
