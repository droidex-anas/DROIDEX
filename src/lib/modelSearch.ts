import type { ModelInfo } from '@droidex/protocol';

// Lower tiers are stronger matches. Compact and fuzzy tiers keep shorthand and
// small typos relevant without letting them outrank direct word matches.
const EXACT_WORD = 0;
const WORD_PREFIX = 1;
const WORD_SUBSTRING = 2;
const COMPACT_BOUNDARY = 3;
const COMPACT_SUBSTRING = 4;
const ONE_LETTER_EDIT = 5;
const TIGHT_SUBSEQUENCE = 6;

const COMPACT_PART = /[\p{L}\p{N}\u{e000}]+/gu;
const DECIMAL_SIZE = /(\d)\.(\d+(?:x\d+(?:\.\d+)?)?[bmkg])(?![a-z0-9])/giu;
const QUALIFIER = /\b(?:deprecated|preview|beta|experimental)\b/i;
const FIELD_TOKEN =
  /(?:\d{4}-\d{2}-\d{2}|(?:a)?\d+(?:\.\d+)?(?:x\d+(?:\.\d+)?)?[bmkg](?![a-z0-9])|[\p{L}\p{N}]+)/giu;

interface QueryToken {
  text: string;
  numericVersion: number[] | undefined;
}

/** What a search reads of a model, whichever list it comes from. */
type SearchedModel = Pick<ModelInfo, 'id' | 'displayName' | 'provider' | 'isDefault'>;

interface IndexedModel<Model extends SearchedModel = SearchedModel> {
  model: Model;
  index: number;
  words: string[];
  compacts: string[];
  rawTokens: string[][];
  noiseWords: string[];
  version: number[] | undefined;
  qualified: boolean;
}

interface RankedModel<Model extends SearchedModel = SearchedModel> {
  indexed: IndexedModel<Model>;
  rank: number;
}

/**
 * Models matching `query`, best first. An empty query keeps the provider's
 * catalog order: that order carries the harness's own default and curation.
 */
export function searchModels<Model extends SearchedModel>(
  models: readonly Model[],
  query: string,
): Model[] {
  const tokens = queryTokens(query);
  if (tokens.length === 0) return [...models];

  const matches: RankedModel<Model>[] = [];
  for (const indexed of models.map((model, index) => indexModel(model, index))) {
    const rank = modelRank(indexed, tokens);
    if (rank !== null) matches.push({ indexed, rank });
  }
  matches.sort(compareRankedModels);
  return matches.map((match) => match.indexed.model);
}

function indexModel<Model extends SearchedModel>(model: Model, index: number): IndexedModel<Model> {
  const fields = [model.displayName, model.id, model.provider ?? ''];
  const tokensByField = fields.map(fieldTokens);
  return {
    model,
    index,
    words: tokensByField.flat().map((token) => token.text),
    compacts: tokensByField.map(compactField).filter(Boolean),
    rawTokens: tokensByField.map((tokens) => tokens.map((token) => token.text)),
    noiseWords: tokensByField
      .flat()
      .filter((token) => token.noise)
      .map((token) => token.text),
    version: extractVersion(model.displayName, model.id),
    qualified: QUALIFIER.test(model.displayName) || QUALIFIER.test(model.id),
  };
}

function queryTokens(query: string): QueryToken[] {
  return query
    .trim()
    .toLowerCase()
    .split(/\s+/u)
    .flatMap((raw) => {
      const text = compactText(raw);
      return text ? [{ text, numericVersion: numericVersion(raw) }] : [];
    });
}

function compactText(text: string): string {
  const decimalDotted = text.replace(DECIMAL_SIZE, '$1\u{e000}$2');
  return (decimalDotted.match(COMPACT_PART) ?? []).join('').replaceAll('\u{e000}', '.');
}

interface FieldToken {
  text: string;
  noise: boolean;
}

// Dates and parameter sizes are tokenized as complete units before ordinary
// alphanumeric splitting, so decimal sizes and ISO dates cannot fragment.
function fieldTokens(text: string): FieldToken[] {
  const tokens: FieldToken[] = [];
  for (const match of text.toLowerCase().matchAll(FIELD_TOKEN)) {
    const raw = match[0];
    const compact = compactText(raw);
    if (!compact) continue;
    tokens.push({ text: compact, noise: isNumericMetadata(raw, compact) });
  }
  return tokens;
}

function isNumericMetadata(raw: string, compact: string): boolean {
  return (
    /^\d{4}-\d{2}-\d{2}$/.test(raw) ||
    /^\d{4,}$/.test(compact) ||
    /^(?:a)?\d+(?:\.\d+)?(?:x\d+(?:\.\d+)?)?[bmkg]$/.test(raw)
  );
}

// Version-oriented compact matching removes numeric metadata so its digits
// cannot glue onto the real version. Raw token-aligned matching below still
// preserves exact IDs and explicit size tokens.
function compactField(tokens: readonly FieldToken[]): string {
  return tokens
    .filter((token) => !token.noise)
    .map((token) => token.text)
    .join('');
}

function numericVersion(raw: string): number[] | undefined {
  if (!/^\d+[._/-]\d+(?:[._/-]\d+)*$/.test(raw)) return undefined;
  return raw.split(/[._/-]/).map((part) => Number(part));
}

function modelRank(indexed: IndexedModel, tokens: readonly QueryToken[]): number | null {
  let total = 0;
  for (const token of tokens) {
    const rank = tokenRank(token, indexed);
    if (rank === null) return null;
    total += rank;
  }
  return total;
}

function tokenRank(token: QueryToken, indexed: IndexedModel): number | null {
  if ((token.numericVersion || /^\d+$/.test(token.text)) && indexed.noiseWords.includes(token.text))
    return EXACT_WORD;
  if (token.numericVersion || /^\d+$/.test(token.text)) return numericTokenRank(token, indexed);
  if (indexed.words.includes(token.text)) return EXACT_WORD;
  if (indexed.words.some((word) => word.startsWith(token.text))) return WORD_PREFIX;
  if (indexed.words.some((word) => word.includes(token.text))) return WORD_SUBSTRING;
  const aligned = tokenAlignedCompactRank(token.text, indexed);
  if (aligned !== null) return aligned;
  const compact = compactTokenRank(token.text, indexed.compacts);
  if (compact !== null) return compact;
  if (indexed.words.some((word) => oneLetterEdit(token.text, word))) return ONE_LETTER_EDIT;
  return tightSubsequenceRank(token.text, indexed);
}

function tightSubsequenceRank(token: string, indexed: IndexedModel): number | null {
  if (!indexed.compacts.some((compact) => tightSubsequence(token, compact))) return null;
  const trailing = /\d+$/.exec(token)?.[0];
  if (trailing && trailing.length >= 2 && indexed.version?.join('') === trailing) {
    return ONE_LETTER_EDIT;
  }
  return TIGHT_SUBSEQUENCE;
}

function tokenAlignedCompactRank(token: string, indexed: IndexedModel): number | null {
  if (!isTokenAlignedCompact(token, indexed.rawTokens)) return null;
  const trailing = /\d+$/.exec(token)?.[0];
  const versionCompact = indexed.version?.join('') ?? '';
  if (
    trailing &&
    trailing.length >= 2 &&
    versionCompact.startsWith(trailing) &&
    versionCompact !== trailing
  ) {
    return COMPACT_SUBSTRING;
  }
  return COMPACT_BOUNDARY;
}

function isTokenAlignedCompact(token: string, fields: readonly string[][]): boolean {
  for (const tokens of fields) {
    for (let start = 0; start < tokens.length; start += 1) {
      let compact = '';
      for (let end = start; end < tokens.length; end += 1) {
        compact += tokens[end];
        if (compact === token) return true;
        if (compact.length >= token.length || !token.startsWith(compact)) break;
      }
    }
  }
  return false;
}

function compactTokenRank(token: string, compacts: readonly string[]): number | null {
  let best: number | null = null;
  for (const compact of compacts) {
    for (let at = compact.indexOf(token); at >= 0; at = compact.indexOf(token, at + 1)) {
      const rank = extendsDigitRun(token, compact, at) ? COMPACT_SUBSTRING : COMPACT_BOUNDARY;
      if (best === null || rank < best) best = rank;
    }
  }
  return best;
}

// A multi-digit compact suffix such as the 51 in gpt51 is exact at a numeric
// boundary, but only a prefix extension in gpt510. One trailing digit stays
// broad: gpt5 means the whole 5.x family, not exactly version 5.
function extendsDigitRun(token: string, compact: string, start: number): boolean {
  const leading = /^\d+/.exec(token)?.[0].length ?? 0;
  const trailing = /\d+$/.exec(token)?.[0].length ?? 0;
  return (
    (leading >= 2 && /^\p{N}$/u.test(compact[start - 1] ?? '')) ||
    (trailing >= 2 && /^\p{N}$/u.test(compact[start + token.length] ?? ''))
  );
}

// Numeric tokens constrain the extracted model version instead of falling
// through into date stamps or parameter sizes. Bare one-digit tokens are broad
// family constraints; multi-digit shorthand keeps exact digit boundaries.
function numericTokenRank(token: QueryToken, indexed: IndexedModel): number | null {
  const version = indexed.version;
  if (!version) return null;
  const compact = version.join('');
  if (token.numericVersion) {
    if (token.numericVersion.every((part, index) => (version[index] ?? 0) === part)) {
      const extended = version.slice(token.numericVersion.length).some((part) => part !== 0);
      return extended ? WORD_PREFIX : EXACT_WORD;
    }
    return compact.startsWith(token.text) ? COMPACT_SUBSTRING : null;
  }
  if (token.text.length === 1) {
    return String(version[0]) === token.text ? WORD_PREFIX : null;
  }
  if (compact === token.text) return EXACT_WORD;
  return compact.startsWith(token.text) ? COMPACT_SUBSTRING : null;
}

function extractVersion(displayName: string, id: string): number[] | undefined {
  for (const text of [displayName, id]) {
    for (const match of text.matchAll(/(\d+(?:[._-]\d+)*)(\p{L}*)/gu)) {
      const version = cleanVersion(match[1], match[2]);
      if (version) return version;
    }
  }
  return undefined;
}

// Date-like build suffixes (20251101, 0731) and parameter/context sizes
// (120B, 1M, 8x7B) are not model versions. In hyphenated forms such as
// Qwen2.5-72B only the size segment is discarded, preserving 2.5.
function cleanVersion(numericText: string, suffix: string): number[] | undefined {
  let versionText = numericText;
  if (/^(?:b|k|m|g|x|kb|mb|gb)$/i.test(suffix)) {
    const withoutSize = stripParameterPart(numericText);
    if (!withoutSize) return undefined;
    versionText = withoutSize;
  }
  const parts = versionText.split(/[._-]/);
  if (parts.length === 0 || parts[0].length >= 4) return undefined;
  const version: number[] = [];
  for (const part of parts) {
    if (part.length >= 4) break;
    version.push(Number(part));
  }
  return version.length > 0 ? version : undefined;
}

function stripParameterPart(numericText: string): string | undefined {
  const separator = Math.max(numericText.lastIndexOf('-'), numericText.lastIndexOf('_'));
  return separator > 0 ? numericText.slice(0, separator) : undefined;
}

function compareRankedModels(a: RankedModel, b: RankedModel): number {
  const rank = a.rank - b.rank;
  if (rank !== 0) return rank;
  const version = compareVersionsDesc(a.indexed.version, b.indexed.version);
  if (version !== 0) return version;
  if (a.indexed.model.isDefault !== b.indexed.model.isDefault) {
    return a.indexed.model.isDefault ? -1 : 1;
  }
  if (a.indexed.qualified !== b.indexed.qualified) return a.indexed.qualified ? 1 : -1;
  const nameLength = a.indexed.model.displayName.length - b.indexed.model.displayName.length;
  if (nameLength !== 0) return nameLength;
  const name = a.indexed.model.displayName.localeCompare(b.indexed.model.displayName);
  if (name !== 0) return name;
  const id = a.indexed.model.id.localeCompare(b.indexed.model.id);
  return id !== 0 ? id : a.indexed.index - b.indexed.index;
}

function compareVersionsDesc(
  a: readonly number[] | undefined,
  b: readonly number[] | undefined,
): number {
  if (!a && !b) return 0;
  if (!a) return 1;
  if (!b) return -1;
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    const difference = (b[index] ?? 0) - (a[index] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
}

// One-letter substitutions, insertions, deletions, and adjacent transpositions
// cover catalog typos such as opsu/sonet/clade. Edits involving digits are not
// fuzzy: a wrong digit usually means another model version, not a typo.
function oneLetterEdit(input: string, word: string): boolean {
  const a = Array.from(input);
  const b = Array.from(word);
  if (a.length < 4 || b.length < 4 || Math.abs(a.length - b.length) > 1) return false;
  if (a.length === b.length) return sameLengthEdit(a, b);
  return a.length < b.length ? oneInsertion(a, b) : oneInsertion(b, a);
}

function sameLengthEdit(a: readonly string[], b: readonly string[]): boolean {
  const mismatches: number[] = [];
  for (let index = 0; index < a.length; index += 1) {
    if (a[index] !== b[index]) mismatches.push(index);
  }
  if (mismatches.length === 1) {
    const index = mismatches[0];
    return isLetter(a[index]) && isLetter(b[index]);
  }
  if (mismatches.length !== 2) return false;
  const [first, second] = mismatches;
  return (
    second === first + 1 &&
    a[first] === b[second] &&
    a[second] === b[first] &&
    isLetter(a[first]) &&
    isLetter(a[second]) &&
    isLetter(b[first]) &&
    isLetter(b[second])
  );
}

function oneInsertion(short: readonly string[], long: readonly string[]): boolean {
  let shortIndex = 0;
  let longIndex = 0;
  let skipped: string | undefined;
  while (shortIndex < short.length && longIndex < long.length) {
    if (short[shortIndex] === long[longIndex]) {
      shortIndex += 1;
      longIndex += 1;
      continue;
    }
    if (skipped !== undefined) return false;
    skipped = long[longIndex];
    longIndex += 1;
  }
  if (shortIndex < short.length) return false;
  return isLetter(skipped ?? long[longIndex]);
}

function isLetter(char: string | undefined): boolean {
  return char !== undefined && /^\p{L}$/u.test(char);
}

// Compact shorthand may skip at most one letter inside its matched span, so
// gp6 finds GPT-6 without also making GPT-5.6 relevant.
function tightSubsequence(token: string, compact: string): boolean {
  if (token.length < 3) return false;
  for (
    let start = compact.indexOf(token[0]);
    start >= 0;
    start = compact.indexOf(token[0], start + 1)
  ) {
    if (tightSubsequenceFrom(token, compact, start)) return true;
  }
  return false;
}

function tightSubsequenceFrom(token: string, compact: string, start: number): boolean {
  let at = start;
  let previous = start;
  for (let index = 1; index < token.length; index += 1) {
    at = compact.indexOf(token[index], at + 1);
    if (at < 0) return false;
    for (let skipped = previous + 1; skipped < at; skipped += 1) {
      if (/^\p{N}$/u.test(compact[skipped])) return false;
    }
    previous = at;
  }
  return at - start + 1 <= token.length + 1;
}
