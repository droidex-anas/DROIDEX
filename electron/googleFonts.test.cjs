const assert = require('node:assert/strict');
const test = require('node:test');
const { embedGoogleFonts } = require('./googleFonts.cjs');

const WOFF2 = (size) => Buffer.concat([Buffer.from('wOF2'), Buffer.alloc(size - 4)]);
const LATIN = 'U+0000-00FF, U+0131';
const GREEK = 'U+0370-03FF';

const face = (url, range, weight = 400) => `/* subset */
@font-face {
  font-family: 'Inter';
  font-style: normal;
  font-weight: ${String(weight)};
  src: url(${url}) format('woff2');
  unicode-range: ${range};
}
`;

/** Google Fonts as the css2 API and its font host answer, with what was asked of them. */
function googleFonts(files, sheets) {
  const asked = [];
  const fetch = async (url, init) => {
    asked.push(url);
    assert.match(init.headers['User-Agent'], /Chrome/);
    if (url.startsWith('https://fonts.googleapis.com/css2?family=')) {
      const sheet = sheets[decodeURIComponent(url.split('family=')[1])];
      return sheet === undefined
        ? new Response('', { status: 400 })
        : new Response(sheet, { status: 200 });
    }
    if (files[url]) return new Response(files[url]);
    throw new Error(`unexpected ${url}`);
  };
  return { fetch, asked };
}

test('a face keeps Latin and the subsets its text needs, and weights sharing a file share a face', async () => {
  const variable = 'https://fonts.gstatic.com/s/inter/latin.woff2';
  const greek = 'https://fonts.gstatic.com/s/inter/greek.woff2';
  const { fetch, asked } = googleFonts(
    { [variable]: WOFF2(40), [greek]: WOFF2(20) },
    {
      'Inter:ital,wght@0,400': face(greek, GREEK) + face(variable, LATIN),
      'Inter:ital,wght@0,600': face(greek, GREEK, 600) + face(variable, LATIN, 600),
    },
  );
  const { fonts, missing } = await embedGoogleFonts(
    [
      { family: 'Inter', weight: 400, italic: false, characters: 'Hello →' },
      { family: 'Inter', weight: 600, italic: false, characters: 'Ωμέγα' },
    ],
    fetch,
  );
  // No subset lists the arrow, so it falls back; the design's text never goes to Google.
  assert.deepEqual(missing, []);
  assert.ok(asked.every((url) => !url.includes('text=')));
  assert.deepEqual(
    fonts.map(({ woff2, ...font }) => [font, Buffer.from(woff2, 'base64').length]),
    [
      [{ family: 'Inter', italic: false, weight: [400, 600], unicodeRange: LATIN }, 40],
      [{ family: 'Inter', italic: false, weight: [600, 600], unicodeRange: GREEK }, 20],
    ],
  );
  assert.equal(asked.filter((url) => url === variable).length, 1);
});
