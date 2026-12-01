import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  DroidProxyMark,
  ModelIcon,
  isDroidProxyModel,
  providerOf,
  resolveModelProvider,
  shortModelName,
} from './ModelIcon';
import type { ModelInfo } from '@droidex/protocol';

function custom(id: string, displayName: string, provider = 'openai'): ModelInfo {
  return { id, displayName, provider, isCustom: true };
}

test('model identity decides before the generic provider field', () => {
  assert.equal(
    providerOf(
      custom(
        'custom:droidproxy:muse-spark-1.3-contributor',
        'DroidProxy: Meta: Muse Spark 1.3 Contributor',
      ),
    ),
    'meta',
  );
  assert.equal(providerOf(custom('custom:droidproxy:grok-4.7', 'DroidProxy: Grok 4.7')), 'xai');
  assert.equal(providerOf(custom('custom:droidproxy:kimi-k3', 'DroidProxy: Kimi K3')), 'kimi');
  assert.equal(
    providerOf(custom('custom:droidproxy:gpt-6-sol', 'DroidProxy: GPT 6 Sol')),
    'openai',
  );
  assert.equal(
    providerOf(
      custom(
        'custom:droidproxy:antigravity-gemini-3.1-pro',
        'DroidProxy: Antigravity: Gemini 3.1 Pro (High)',
      ),
    ),
    'google',
  );
});

test('without a recognizable identity, built-ins use their provider and custom models no mark', () => {
  assert.equal(providerOf(custom('custom:acme:command-r', 'Command R')), 'default');
  assert.equal(providerOf(custom('custom:acme:phi-4', 'Phi 4', 'anthropic')), 'default');
  assert.equal(
    providerOf({ id: 'gpt-4o', displayName: 'GPT 4o', provider: 'openai', isCustom: false }),
    'openai',
  );
  assert.equal(
    providerOf({
      id: 'claude-opus-4-8',
      displayName: 'Opus',
      provider: 'anthropic',
      isCustom: false,
    }),
    'anthropic',
  );
  assert.equal(providerOf(undefined, undefined), 'default');
});

test('makers win over subscription wrappers, with word-boundary tokens', () => {
  assert.equal(
    providerOf(
      custom('custom:droidproxy:copilot-claude-opus-4-8', 'DroidProxy: GitHub Copilot: Opus 4.8'),
    ),
    'anthropic',
  );
  assert.equal(providerOf(custom('custom:acme:copilot-gpt-4o', 'Copilot GPT 4o')), 'openai');
  assert.equal(providerOf(custom('custom:acme:plain-copilot', 'Plain Copilot Model')), 'copilot');
  // Substring lookalikes stay unrecognized: amused is not Muse, a GitHub
  // path prefix is not Copilot.
  assert.equal(providerOf(custom('custom:acme:amused-1', 'Amused 1')), 'default');
  assert.equal(providerOf(custom('github/gpt-4o', 'github/gpt-4o')), 'openai');
});

test("a model with no maker mark falls back to its harness's", () => {
  const served = { id: 'opencode/big-pickle', displayName: 'Big Pickle', isCustom: false };
  assert.equal(providerOf(served), 'default');
  assert.equal(resolveModelProvider(served, undefined, 'opencode'), 'opencode');
  assert.equal(
    providerOf({ id: 'deepseek/deepseek-v4', displayName: 'DeepSeek V4', isCustom: false }),
    'default',
  );
});

test('droidproxy models are detected by id and shown without the text prefix', () => {
  const proxied = custom('custom:droidproxy:gpt-6-sol', 'DroidProxy: GPT 6 Sol');
  assert.equal(isDroidProxyModel(proxied), true);
  assert.equal(isDroidProxyModel(undefined, 'custom:droidproxy:gpt-6-sol'), true);
  assert.equal(shortModelName(proxied.displayName), 'GPT 6 Sol');

  const plain = { id: 'gpt-4o', displayName: 'GPT 4o', provider: 'openai', isCustom: false };
  assert.equal(isDroidProxyModel(plain), false);
  assert.equal(isDroidProxyModel(undefined, undefined), false);
  assert.equal(shortModelName('GPT 4o'), 'GPT 4o');
  assert.equal(
    shortModelName('DroidProxy: Antigravity: Gemini 3.1 Pro (High)'),
    'Gemini 3.1 Pro (High)',
  );
  assert.equal(
    shortModelName('DroidProxy: Meta: Muse Spark 1.3 Contributor'),
    'Muse Spark 1.3 Contributor',
  );
  // Qualifiers survive without the proxy prefix: they are the only origin
  // signal a direct custom model has.
  assert.equal(shortModelName('Meta: Muse Spark 1.3 API'), 'Meta: Muse Spark 1.3 API');
});

test('the droidproxy mark masks the vendored glyph', () => {
  const html = renderToStaticMarkup(createElement(DroidProxyMark, { size: 14 }));
  assert.match(html, /droidproxy-glyph\.png/);
  assert.match(html, /via DroidProxy/);
});

test('the OpenCode mark keeps the official transparent two-tone geometry', () => {
  const html = renderToStaticMarkup(createElement(ModelIcon, { provider: 'opencode', size: 16 }));
  assert.match(html, /<svg[^>]*viewBox="0 0 240 300"/);
  assert.match(
    html,
    /<path(?=[^>]*d="M180 240H60V120H180V240Z")(?=[^>]*fill-opacity="0\.2")[^>]*>/,
  );
  assert.match(
    html,
    /<path(?=[^>]*d="M180 240H60V120H180V240Z")(?=[^>]*fill-opacity="0\.28")[^>]*>/,
  );
  assert.match(
    html,
    /<path(?=[^>]*d="M180 60H60V240H180V60ZM240 300H0V0H240V300Z")(?=[^>]*fill="currentColor")[^>]*>/,
  );
});
