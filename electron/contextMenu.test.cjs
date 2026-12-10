const test = require('node:test');
const assert = require('node:assert/strict');
const { installContextMenu } = require('./contextMenu.cjs');

function menuTemplates() {
  let onContextMenu;
  const popups = [];
  installContextMenu({
    webContents: {
      on(event, handler) {
        if (event === 'context-menu') onContextMenu = handler;
      },
      replaceMisspelling() {},
      session: {
        addWordToSpellCheckerDictionary() {},
        fetch: async () => new Response(),
      },
    },
    clipboard: { writeText() {}, writeImage() {} },
    openExternal: async () => {},
    logError() {},
    Menu: {
      buildFromTemplate: (template) => ({ popup: () => popups.push(template) }),
    },
    window: {},
  });
  return (srcURL) => {
    popups.length = 0;
    onContextMenu({}, { mediaType: 'image', srcURL });
    return popups[0] ?? [];
  };
}

test('Copy Image is offered only for image protocols copy can read', () => {
  const templateFor = menuTemplates();
  for (const url of [
    'droidex-img:?p=%2Ftmp%2Fimage.png',
    'data:image/png;base64,AAAA',
    'https://example.com/image.png',
    'http://example.com/image.png',
  ]) {
    assert.ok(
      templateFor(url).some((item) => item.label === 'Copy Image'),
      `${url} keeps its working Copy Image action`,
    );
  }
  for (const url of ['droidex-favicon:example.com', 'blob:https://example.com/image']) {
    assert.equal(
      templateFor(url).some((item) => item.label === 'Copy Image'),
      false,
      `${url} does not offer a broken Copy Image action`,
    );
  }
});
