import assert from 'node:assert/strict';
import { test } from 'node:test';
import { catalogRowText } from './catalogRowText';

test('a name loses its namespace and file extension and reads in sentence case', () => {
  assert.equal(catalogRowText({ name: 'superpowers:frontend-design' }).name, 'Frontend design');
  assert.equal(catalogRowText({ name: 'git/commit_all.md' }).name, 'Commit all');
  assert.equal(catalogRowText({ name: 'review' }).name, 'Review');
  // A display name is the author's own, product capitals and all.
  assert.equal(
    catalogRowText({ name: 'gdrive', displayName: 'Google Drive' }).name,
    'Google Drive',
  );
});

test('a description is its first sentence, in plain text, without the closing period', () => {
  const { description } = catalogRowText({
    name: 'pdf',
    description:
      '## PDF\n\nRead **PDF** files, e.g. reports, with `pdftotext`. Then [summarise](https://x.dev) them.',
  });
  assert.equal(description, 'Read PDF files, e.g. reports, with pdftotext');
});

test('a long first sentence is cut at a clause, or else at a word with an ellipsis', () => {
  const clause = catalogRowText({
    name: 'brainstorming',
    description:
      'Use when starting any creative work - explores intent, requirements and design before implementation.',
  });
  assert.equal(clause.description, 'Use when starting any creative work');

  const word = catalogRowText({
    name: 'long',
    description:
      'Generates thoroughly documented production grade components for every supported framework target',
  });
  assert.equal(
    word.description,
    'Generates thoroughly documented production grade components for…',
  );
  assert.doesNotMatch(word.description, /\w…\w/);
});

test('snake_case words keep their underscores and a missing description stays empty', () => {
  assert.equal(
    catalogRowText({ name: 'x', description: 'Sets my_flag_value for *this* run.' }).description,
    'Sets my_flag_value for this run',
  );
  assert.equal(catalogRowText({ name: 'x' }).description, '');
});
