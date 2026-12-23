const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createBrowserChanges } = require('./browserChanges.cjs');

test('a step tells what is new, what came back and what went, and nothing it told before', async () => {
  const page = [
    { depth: 0, text: '- RootWebArea "Shop" [ref=e1]', ref: 'e1' },
    { depth: 1, text: '- main [ref=e2]', ref: 'e2' },
    { depth: 2, text: '- button "Edit" [ref=e3]', ref: 'e3' },
    { depth: 2, text: '- status [ref=e4]', ref: 'e4' },
  ];
  const dialog = [
    page[0],
    { depth: 1, text: '- dialog "Edit item" [ref=e5]', ref: 'e5' },
    { depth: 2, text: '- textbox "Title" [ref=e6]', ref: 'e6' },
  ];
  const saved = [...page, { depth: 3, text: '- text "Saved."' }];
  let lines = page;
  const reading = { pageLines: async () => lines };
  const changes = createBrowserChanges({ reading, isFetching: () => false });
  const entry = { documents: 1 };
  await changes.look({}, entry);

  lines = dialog;
  assert.equal(
    await changes.since({}, entry),
    [
      'New or changed on the page:',
      '- dialog "Edit item" [ref=e5]',
      '  - textbox "Title" [ref=e6]',
      'Gone or hidden: main with button "Edit"',
    ].join('\n'),
  );

  lines = saved;
  assert.equal(
    await changes.since({}, entry),
    [
      'New or changed on the page:',
      '- status [ref=e4]',
      '  - text "Saved."',
      'Back on the page: main [ref=e2]',
      'Gone or hidden: dialog "Edit item"',
    ].join('\n'),
  );
  assert.equal(await changes.since({}, entry), "Nothing in the page's text or controls changed.");

  entry.documents = 2;
  assert.equal(await changes.since({}, entry), '');
});
