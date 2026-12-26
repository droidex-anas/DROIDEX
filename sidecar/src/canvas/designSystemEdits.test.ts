import assert from 'node:assert/strict';
import test from 'node:test';
import {
  applyDocumentChanges,
  documentChangesSchema,
  type DocumentChange,
} from './designSystemEdits.js';
import type { DocumentSection } from '@droidex/protocol';
import { SAMPLE_KIT } from '../testing/sampleKit.js';

const base = SAMPLE_KIT.sections;

function apply(...changes: DocumentChange[]): DocumentSection[] {
  return applyDocumentChanges(base, changes);
}

function items(sections: DocumentSection[]) {
  return sections.flatMap((section) => section.items.map((item) => ({ section, item })));
}

function token(sections: DocumentSection[], name: string) {
  for (const { section, item } of items(sections)) {
    if (item.kind !== 'group') continue;
    const found = item.tokens.find((entry) => entry.name === name);
    if (found) return { section: section.id, group: item.title, token: found };
  }
  return null;
}

test('changes find tokens, notes and previews by their natural keys and keep their ids', () => {
  const before = items(base);
  const note = before.find(({ item }) => item.kind === 'note')?.item;
  const preview = before.find(({ item }) => item.kind === 'preview')?.item;
  assert.ok(note?.kind === 'note' && preview?.kind === 'preview');
  const accent = token(base, '--ds-accent');
  assert.ok(accent);

  const changed = apply(
    { set: 'token', name: '--ds-accent', light: '#c2410c' },
    { set: 'token', name: '--ds-accent', note: 'Primary actions only.' },
    { set: 'note', label: note.label, body: 'Shorter rules.' },
    { set: 'preview', title: preview.title, example: preview.example, width: 640, height: 320 },
  );

  const darkBefore = 'value' in accent.token ? accent.token.value : accent.token.dark;
  assert.deepEqual(token(changed, '--ds-accent'), {
    section: accent.section,
    group: accent.group,
    token: {
      name: '--ds-accent',
      note: 'Primary actions only.',
      light: '#c2410c',
      dark: darkBefore,
    },
  });
  const after = items(changed).map(({ item }) => item);
  assert.deepEqual(
    after.find((item) => item.id === note.id),
    { ...note, body: 'Shorter rules.' },
  );
  assert.deepEqual(
    after.find((item) => item.id === preview.id),
    { ...preview, width: 640, height: 320 },
  );
  assert.equal(after.length, before.length);
  assert.deepEqual(base, SAMPLE_KIT.sections, 'the base is not changed');
});

test('a save carries at most 200 changes, and an agent cannot bring an image of its own', () => {
  const change = { set: 'token', name: '--ds-accent', value: '#000' };
  assert.equal(documentChangesSchema.safeParse(Array(200).fill(change)).success, true);
  assert.equal(documentChangesSchema.safeParse(Array(201).fill(change)).success, false);
  assert.throws(() => apply({ set: 'asset', name: 'Logo', assetId: 'a'.repeat(64) }), {
    code: 'invalid_input',
    message: /Only images the user added/,
  });
});
