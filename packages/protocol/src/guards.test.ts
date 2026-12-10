import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  arr,
  boundedInt,
  boundedStr,
  fields,
  isBool,
  isNonEmptyStr,
  isNonNegInt,
  isNum,
  isPosInt,
  isRecord,
  isStr,
  lit,
  nullable,
  obj,
  oneOf,
  opt,
  or,
  rec,
  strictObj,
  tagged,
} from './guards.js';

describe('protocol guards', () => {
  it('validates primitives and numeric bounds', () => {
    assert.equal(isRecord({}), true);
    assert.equal(isRecord([]), false);
    assert.equal(isRecord(null), false);
    assert.equal(isStr('a'), true);
    assert.equal(isNonEmptyStr(''), false);
    assert.equal(isBool(false), true);
    assert.equal(isNum(NaN), false);
    assert.equal(isNum(Infinity), false);
    assert.equal(isNonNegInt(0), true);
    assert.equal(isNonNegInt(-1), false);
    assert.equal(isNonNegInt(1.5), false);
    assert.equal(isPosInt(0), false);
    assert.equal(isPosInt(1), true);
    assert.equal(boundedStr(3)('abc'), true);
    assert.equal(boundedStr(3)('abcd'), false);
    assert.equal(boundedStr(3)(''), false);
    assert.equal(boundedInt(1, 3)(2), true);
    assert.equal(boundedInt(1, 3)(4), false);
  });

  it('validates literals, unions, arrays, records, and strict objects', () => {
    const isMode = oneOf(['a', 'b'] as const);
    assert.equal(lit('x')('x'), true);
    assert.equal(isMode('a'), true);
    assert.equal(isMode('c'), false);
    assert.equal(opt(isStr)(undefined), true);
    assert.equal(opt(isStr)(1), false);
    assert.equal(nullable(isStr)(null), true);
    assert.equal(arr(isPosInt, 2)([1, 2]), true);
    assert.equal(arr(isPosInt, 2)([1, 2, 3]), false);
    assert.equal(rec(isBool, 1)({ a: true }), true);
    assert.equal(rec(isBool, 1)({ a: true, b: false }), false);
    assert.equal(or(isStr, isBool)(true), true);
    assert.equal(or(isStr, isBool)(5), false);

    const isOpen = obj({ a: isStr });
    const isClosed = strictObj({ a: isStr, b: opt(isBool) });
    assert.equal(isOpen({ a: 'ok', extra: 1 }), true);
    assert.equal(isClosed({ a: 'ok' }), true);
    assert.equal(isClosed({ a: 'ok', extra: 1 }), false);
  });

  it('dispatches discriminated unions exhaustively via tagged', () => {
    type Msg = { kind: 'ping' } | { kind: 'count'; n: number };
    const isMsg = tagged<'kind', Msg>('kind', {
      ping: () => true,
      count: fields({ n: isPosInt }),
    });
    assert.equal(isMsg({ kind: 'ping' }), true);
    assert.equal(isMsg({ kind: 'count', n: 3 }), true);
    assert.equal(isMsg({ kind: 'count', n: 0 }), false);
    assert.equal(isMsg({ kind: 'other' }), false);
    assert.equal(isMsg(null), false);
  });
});
