import {
  arr,
  boundedStr,
  fields,
  isBool,
  isNonNegInt,
  isOptNonNegInt,
  isRecord,
  isStr,
  nullable,
  obj,
  oneOf,
  opt,
  tagged,
  type CanvasBuildOutcome,
} from '@droidex/protocol';
import { id } from './wireChecks';

const MAX_SOURCE_ELEMENTS = 8192;
export const MAX_BUILD_DIAGNOSTICS = 64;
export const MAX_SOURCE_FILE_BYTES = 256 * 1024;
const MAX_OUTLINE_LABEL_CODE_POINTS = 64;

const isOutlineKind = oneOf(['element', 'instance', 'repeat', 'condition'] as const);
const isOutlineLock = oneOf(['repeated', 'shared', 'computed', 'kit'] as const);
const isOutlineVisibility = oneOf(['shown', 'hidden', 'computed', 'display', 'attribute'] as const);
const isEditability = oneOf(['literal', 'computed', 'shared'] as const);

export function isOutlineNodeId(value: unknown): boolean {
  return isStr(value) && /^[0-9a-f]{16}$/.test(value);
}

function isOutlineLabel(value: unknown): boolean {
  return (
    isStr(value) &&
    value.length > 0 &&
    value.length <= MAX_OUTLINE_LABEL_CODE_POINTS * 2 &&
    !/[\r\n]/.test(value) &&
    Array.from(value).length <= MAX_OUTLINE_LABEL_CODE_POINTS
  );
}

function isSourceSpan(value: Record<string, unknown>): boolean {
  const start = value['start'];
  const end = value['end'];
  const line = value['line'];
  return (
    isNonNegInt(start) &&
    isNonNegInt(end) &&
    end > start &&
    end <= MAX_SOURCE_FILE_BYTES &&
    isNonNegInt(line) &&
    line > 0 &&
    line <= MAX_SOURCE_FILE_BYTES
  );
}

const isSourceElement = obj(
  {
    elementId: id,
    file: boundedStr(256),
    tagName: boundedStr(MAX_SOURCE_FILE_BYTES),
    component: nullable(boundedStr(MAX_SOURCE_FILE_BYTES)),
    editability: isEditability,
  },
  isSourceSpan,
);

const isOutlineNode = obj(
  {
    nodeId: isOutlineNodeId,
    parentId: nullable(isOutlineNodeId),
    kind: isOutlineKind,
    name: isOutlineLabel,
    lock: nullable(isOutlineLock),
    free: isBool,
    contentFromProps: isBool,
  },
  (v) =>
    (v['text'] === null || (v['kind'] === 'element' && isOutlineLabel(v['text']))) &&
    (v['kind'] === 'element' ? id(v['elementId']) : v['elementId'] === null) &&
    (v['kind'] === 'element' ? isOutlineVisibility(v['visibility']) : v['visibility'] === 'shown'),
);

function hasAcyclicOutlineNodes(value: Record<string, unknown>): boolean {
  const nodes = value['nodes'];
  if (!Array.isArray(nodes)) return false;
  const seen = new Set<unknown>();
  for (const node of nodes) {
    if (!isRecord(node)) return false;
    const nodeId = node['nodeId'];
    const parentId = node['parentId'];
    if (seen.has(nodeId) || (parentId !== null && !seen.has(parentId))) return false;
    seen.add(nodeId);
  }
  return true;
}

const isOutline = obj(
  { truncated: isBool, nodes: arr(isOutlineNode, MAX_SOURCE_ELEMENTS) },
  hasAcyclicOutlineNodes,
);

export const isDiagnostic = obj({
  code: boundedStr(64),
  message: boundedStr(2048),
  file: opt((v) => isStr(v) && v.length <= 320),
  line: isOptNonNegInt,
  column: isOptNonNegInt,
});

const isBuildOutcome = tagged<'status', CanvasBuildOutcome>('status', {
  pending: () => true,
  building: fields({ revisionId: id }),
  ready: fields({
    revisionId: id,
    artifactId: id,
    elements: arr(isSourceElement, MAX_SOURCE_ELEMENTS),
    outline: isOutline,
    diagnostics: arr(isDiagnostic, MAX_BUILD_DIAGNOSTICS),
  }),
  failed: fields({
    revisionId: id,
    diagnostics: arr(isDiagnostic, MAX_BUILD_DIAGNOSTICS),
    lastWorkingRevisionId: nullable(id),
  }),
  cancelled: fields({ revisionId: nullable(id) }),
});

export function isBuild(value: unknown): boolean {
  return isRecord(value) && isNonNegInt(value['generation']) && isBuildOutcome(value);
}
