// Kept apart from the definitions, so a bundle that only reads ids loads neither.
import {
  HARNESSES,
  PROVIDER_KINDS,
  type HarnessDefinition,
  type ProviderKind,
} from './harnesses.js';

type NonEmpty<T> = readonly [T, ...T[]];

function nonEmpty<T>([first, ...rest]: readonly T[]): NonEmpty<T> {
  if (first === undefined) throw new Error('No harness is defined for this list.');
  return [first, ...rest];
}

/** A harness's definition, for reading what may be null on some of them. */
export function harnessDefinition(provider: ProviderKind): HarnessDefinition {
  return HARNESSES[provider];
}

/** One value for every harness. */
export function mapHarnesses<T>(value: (provider: ProviderKind) => T): Record<ProviderKind, T> {
  const values: Partial<Record<ProviderKind, T>> = {};
  for (const provider of PROVIDER_KINDS) values[provider] = value(provider);
  if (!hasEveryHarness(values)) throw new Error('A harness has no value.');
  return values;
}

function hasEveryHarness<T>(
  values: Partial<Record<ProviderKind, T>>,
): values is Record<ProviderKind, T> {
  return PROVIDER_KINDS.every((provider) => provider in values);
}

type HarnessWhere<Shape> = {
  [Kind in ProviderKind]: (typeof HARNESSES)[Kind] extends Shape ? Kind : never;
}[ProviderKind];

/** The harnesses a definition matches, in the pickers' order or the one `order` gives. */
function harnessesWhere<Kind extends ProviderKind>(
  has: (definition: HarnessDefinition) => boolean,
  order: (definition: HarnessDefinition) => number = () => 0,
): NonEmpty<Kind> {
  const matching = PROVIDER_KINDS.filter((provider): provider is Kind =>
    has(harnessDefinition(provider)),
  );
  return nonEmpty(
    matching.sort(
      (left, right) => order(harnessDefinition(left)) - order(harnessDefinition(right)),
    ),
  );
}

const byListOrder = ({ listOrder }: HarnessDefinition) => listOrder;

/** Every harness, for a sentence that names them. */
export const LISTED_HARNESSES = harnessesWhere<ProviderKind>(() => true, byListOrder);

// The harnesses that can answer one question without tools and without leaving
// a chat behind.
export type AnsweringProvider = HarnessWhere<{ answersQuestions: true }>;
export const ANSWERING_PROVIDERS = harnessesWhere<AnsweringProvider>(
  ({ answersQuestions }) => answersQuestions,
  byListOrder,
);

// Those that also know a small model of their own to ask when the user picks none.
export const SMALL_MODEL_PROVIDERS = harnessesWhere<HarnessWhere<{ models: { small: true } }>>(
  ({ models }) => models.small,
  byListOrder,
);

export type LibraryHarnessKey = HarnessWhere<{ library: object }>;
export const LIBRARY_HARNESSES = harnessesWhere<LibraryHarnessKey>(
  ({ library }) => library !== null,
  byListOrder,
);

export type NativeImportProvider = HarnessWhere<{ sessionImport: object }>;
export const NATIVE_IMPORT_PROVIDERS = harnessesWhere<NativeImportProvider>(
  ({ sessionImport }) => sessionImport !== null,
  byListOrder,
);

/** Those whose own server lists and replays their saved chats. DROIDEX reads the files of the rest. */
export type ServedImportProvider = HarnessWhere<{
  sessionImport: object;
  runtime: { kind: 'acp' };
}>;
export type FileImportProvider = Exclude<NativeImportProvider, ServedImportProvider>;
export const isServedImport = (provider: NativeImportProvider): provider is ServedImportProvider =>
  HARNESSES[provider].runtime.kind === 'acp';
export const isFileImport = (provider: NativeImportProvider): provider is FileImportProvider =>
  !isServedImport(provider);

/** The harnesses Bot hands work to, in the order they line up. */
export const BOT_HARNESSES = harnessesWhere<HarnessWhere<{ bot: object }>>(
  ({ bot }) => bot !== null,
  byListOrder,
);

/** The ones Bot itself can run on. It starts on the first that is signed in. */
export type BotHomeHarness = HarnessWhere<{ bot: { home: object } }>;
export const BOT_HOME_HARNESSES = harnessesWhere<BotHomeHarness>(
  ({ bot }) => bot?.home != null,
  ({ bot }) => bot?.routeOrder ?? 0,
);

/** The harnesses a Project's lead and workers can run on. */
export const PROJECT_HARNESSES = harnessesWhere<HarnessWhere<{ projects: object }>>(
  ({ projects }) => projects !== null,
);

/** The harnesses whose CLI the sidecar installs and updates. Droid's has its own setup. */
export type HarnessCliProvider = Exclude<ProviderKind, 'droid'>;
export const HARNESS_CLI_PROVIDERS = nonEmpty(
  PROVIDER_KINDS.filter((provider): provider is HarnessCliProvider => provider !== 'droid'),
);
