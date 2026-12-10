import { boundedStr, isNum, obj } from '@droidex/protocol';

export const id = boundedStr(128);
export const text = boundedStr(2_000);
export const isAppSessionId = boundedStr(200);
export const isRect = obj({ x: isNum, y: isNum, width: isNum, height: isNum });
