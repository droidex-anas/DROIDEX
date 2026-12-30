import assert from 'node:assert/strict';
import test from 'node:test';
import en from './locales/en/permissions.json';
import zhCN from './locales/zh-CN/permissions.json';

test('Simplified Chinese preserves every English key and placeholder in permission prompts', () => {
  const translations: Record<string, string> = zhCN;
  const placeholders = (text: string) => (text.match(/{{\w+}}/g) ?? []).sort();
  assert.deepEqual(Object.keys(zhCN).sort(), Object.keys(en).sort());
  for (const [key, text] of Object.entries(en)) {
    const translation = translations[key];
    assert.ok(typeof translation === 'string' && translation.trim(), key);
    assert.deepEqual(placeholders(translation), placeholders(text), key);
  }
});
