import assert from 'node:assert/strict';
import test from 'node:test';
import askUserEn from './locales/en/askUser.json';
import askUserZhCN from './locales/zh-CN/askUser.json';
import permissionsEn from './locales/en/permissions.json';
import permissionsZhCN from './locales/zh-CN/permissions.json';
import planApprovalEn from './locales/en/planApproval.json';
import planApprovalZhCN from './locales/zh-CN/planApproval.json';

const CATALOGS: readonly [string, Record<string, string>, Record<string, string>][] = [
  ['askUser', askUserEn, askUserZhCN],
  ['permissions', permissionsEn, permissionsZhCN],
  ['planApproval', planApprovalEn, planApprovalZhCN],
];

test('Simplified Chinese preserves every English key and placeholder across catalogs', () => {
  const placeholders = (text: string) => (text.match(/{{\w+}}/g) ?? []).sort();
  for (const [area, en, zhCN] of CATALOGS) {
    assert.deepEqual(Object.keys(zhCN).sort(), Object.keys(en).sort(), area);
    for (const [key, text] of Object.entries(en)) {
      const translation = zhCN[key];
      assert.ok(typeof translation === 'string' && translation.trim(), `${area}.${key}`);
      assert.deepEqual(placeholders(translation), placeholders(text), `${area}.${key}`);
    }
  }
});
