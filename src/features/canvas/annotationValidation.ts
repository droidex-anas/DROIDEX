import {
  arr,
  boundedStr,
  fields,
  isBool,
  isNonNegInt,
  isNum,
  obj,
  oneOf,
  tagged,
  type Annotation,
  type AnnotationAuthor,
} from '@droidex/protocol';
import { id, isAppSessionId } from './wireChecks';

export const MAX_ANNOTATIONS = 256;
const MAX_ANNOTATION_UPSERTS = 64;
const MAX_ANNOTATION_DELETES = 256;
const MAX_PATH_POINTS = 2048;
const MAX_ANNOTATION_TEXT_LENGTH = 2000;
const MAX_COORDINATE = 10_000_000;

const isCoordinate = (v: unknown): boolean => isNum(v) && Math.abs(v) <= MAX_COORDINATE;
const isPoint = obj({ x: isCoordinate, y: isCoordinate });
const isAnnotationRect = obj({
  x: isCoordinate,
  y: isCoordinate,
  width: isCoordinate,
  height: isCoordinate,
});

const isAnnotationAuthor = tagged<'kind', AnnotationAuthor>('kind', {
  user: () => true,
  agent: (v) => isAppSessionId(v['chatId']),
});

const annotationBase = fields({
  id,
  color: oneOf(['ink', 'red', 'orange', 'yellow', 'green', 'blue', 'violet'] as const),
  author: isAnnotationAuthor,
  createdAt: isNonNegInt,
  updatedAt: isNonNegInt,
});

const isShapeAnnotation = fields({ rect: isAnnotationRect });
const isTextAnnotation = fields({
  rect: isAnnotationRect,
  text: boundedStr(MAX_ANNOTATION_TEXT_LENGTH),
});

const isAnnotationVariant = tagged<'kind', Annotation>('kind', {
  rect: isShapeAnnotation,
  ellipse: isShapeAnnotation,
  text: isTextAnnotation,
  note: isTextAnnotation,
  line: fields(
    { points: arr(isPoint, 2), arrowStart: isBool, arrowEnd: isBool },
    (v) => Array.isArray(v['points']) && v['points'].length === 2,
  ),
  path: fields(
    { points: arr(isPoint, MAX_PATH_POINTS) },
    (v) => Array.isArray(v['points']) && v['points'].length >= 2,
  ),
});

export function isAnnotation(value: unknown): boolean {
  return isAnnotationVariant(value) && annotationBase(value);
}

export const isAnnotationChange = obj({
  version: isNonNegInt,
  upserted: arr(isAnnotation, MAX_ANNOTATION_UPSERTS),
  removedIds: arr(id, MAX_ANNOTATION_DELETES),
});
