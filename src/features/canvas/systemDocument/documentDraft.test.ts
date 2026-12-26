import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { DocumentSection, DesignSystemDocumentView } from '@droidex/protocol';
import {
  changeCount,
  currentDraft,
  discardDraft,
  editDraft,
  type DocumentDraft,
} from './documentDraft';
import { cssTokenValue, displayTokenValue, selfReferenceProblem } from './documentSections';

const base: DocumentSection[] = [
  {
    kind: 'notes',
    id: 'notes',
    title: 'Notes',
    items: [
      { kind: 'note', id: 'rules', label: '1-rules.md', body: 'Calm.', author: 'user' },
      { kind: 'note', id: 'feel', label: '2-feel.md', body: 'Quiet.', author: 'agent' },
      { kind: 'note', id: 'voice', label: '3-voice.md', body: 'Plain.', author: 'user' },
    ],
  },
  {
    kind: 'colors',
    id: 'colors',
    title: 'Colors',
    items: [
      {
        kind: 'group',
        id: 'surfaces',
        title: 'Surfaces',
        tokens: [
          { name: '--ds-bg', light: '#fff', dark: '#111' },
          { name: '--ds-accent', value: '#36f' },
        ],
      },
    ],
  },
];

function kitAt(id: string, version: number): DesignSystemDocumentView {
  return {
    id,
    version,
    latestVersion: version,
    name: 'Kit',
    kind: 'user',
    cover: null,
    sections: base,
    examples: [],
    catalog: [],
    unmapped: [],
    provenance: null,
    savedAt: null,
    savedBy: null,
    proposal: null,
  };
}

function draftOfKit(id: string): DocumentDraft {
  const draft = currentDraft(id);
  assert.ok(draft, `${id} has a draft`);
  return draft;
}

describe('a reference to another token reads and is typed as {name}', () => {
  test('an exact reference, a fallback and a nested fallback round-trip', () => {
    for (const [css, shown] of [
      ['var(--ds-accent)', '{accent}'],
      ['var(--ds-accent, red)', '{accent, red}'],
      ['var(--ds-a, var(--ds-b))', '{a, {b}}'],
    ]) {
      assert.equal(displayTokenValue(css), shown);
      assert.equal(cssTokenValue(shown), css);
    }
  });

  test('a literal spelled like a token stays literal, beside its reference or alone', () => {
    const shown = displayTokenValue('color-mix(in srgb, var(--ds-red) 20%, red)');
    assert.equal(shown, 'color-mix(in srgb, {red} 20%, red)');
    assert.equal(
      cssTokenValue(shown.replace('20%', '30%')),
      'color-mix(in srgb, var(--ds-red) 30%, red)',
    );
    assert.equal(cssTokenValue('red'), 'red');
  });

  test('a quoted string holds no references, and its brackets do not end one', () => {
    for (const [css, shown] of [
      ['var(--ds-font, "A(B")', '{font, "A(B"}'],
      [String.raw`var(--ds-font, 'A\')B')`, String.raw`{font, 'A\')B'}`],
    ]) {
      assert.equal(displayTokenValue(css), shown);
      assert.equal(cssTokenValue(shown), css);
    }
    assert.equal(displayTokenValue('"var(--ds-a)"'), '"var(--ds-a)"');
    assert.equal(cssTokenValue('"{a}"'), '"{a}"');
    assert.equal(selfReferenceProblem('--ds-a', '"var(--ds-a)"'), null);
  });
});

test('a newer read keeps the draft on its base until Discard', () => {
  editDraft(kitAt('refresh', 2), { kind: 'setName', name: 'Calm kit' });
  const newer = kitAt('refresh', 3);
  editDraft(newer, { kind: 'setToken', token: { name: '--ds-accent', value: '#f60' } });
  const kept = draftOfKit('refresh');
  assert.equal(kept.base.version, 2);
  assert.equal(kept.name, 'Calm kit');
  assert.equal(changeCount(kept), 2);

  discardDraft('refresh');
  assert.equal(currentDraft('refresh'), null);
  editDraft(newer, { kind: 'remove', key: 'rules' });
  const fresh = draftOfKit('refresh');
  assert.equal(fresh.base.version, 3);
  assert.equal(fresh.name, 'Kit');
  discardDraft('refresh');
});
