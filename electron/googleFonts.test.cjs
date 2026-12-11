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
      { family: 'Inter', weight: 400, italic: false, characters: 'Hello' },
      { family: 'Inter', weight: 600, italic: false, characters: 'Ωμέγα' },
    ],
    fetch,
  );
  assert.deepEqual(missing, []);
  assert.deepEqual(
    fonts.map(({ woff2, ...font }) => [font, Buffer.from(woff2, 'base64').length]),
    [
      [{ family: 'Inter', italic: false, weight: [400, 600], unicodeRange: LATIN }, 40],
      [{ family: 'Inter', italic: false, weight: [600, 600], unicodeRange: GREEK }, 20],
    ],
  );
  assert.equal(asked.filter((url) => url === variable).length, 1);
});

test('a family Google lacks, cannot be reached for, or that is too large is missing', async () => {
  const huge = 'https://fonts.gstatic.com/s/huge.woff2';
  const { fetch } = googleFonts(
    { [huge]: WOFF2(200 * 1024) },
    { 'Huge:ital,wght@0,400': face(huge, LATIN) },
  );
  const faces = ['SF Pro', 'Huge'].map((family) => ({
    family,
    weight: 400,
    italic: false,
    characters: 'a',
  }));
  assert.deepEqual(await embedGoogleFonts(faces, fetch), {
    fonts: [],
    missing: ['SF Pro', 'Huge'],
  });

  const offline = async () => {
    throw new TypeError('fetch failed');
  };
  assert.deepEqual((await embedGoogleFonts(faces, offline)).missing, ['SF Pro', 'Huge']);

  const controller = new AbortController();
  controller.abort();
  const aborted = async () => {
    throw new DOMException('aborted', 'AbortError');
  };
  await assert.rejects(embedGoogleFonts(faces, aborted, controller.signal), {
    name: 'AbortError',
  });
});

test('characters no subset lists come in one more file cut to just them', async () => {
  const latin = 'https://fonts.gstatic.com/s/inter/latin.woff2';
  const arrow = 'https://fonts.gstatic.com/l/font?kit=arrow';
  const { fetch } = googleFonts(
    { [latin]: WOFF2(40), [arrow]: WOFF2(8) },
    {
      'Inter:ital,wght@0,400': face(latin, LATIN),
      'Inter:ital,wght@0,400&text=→': face(arrow, 'U+0-10FFFF'),
    },
  );
  const { fonts } = await embedGoogleFonts(
    [{ family: 'Inter', weight: 400, italic: false, characters: 'A → B' }],
    fetch,
  );
  assert.deepEqual(
    fonts.map(({ unicodeRange, woff2 }) => [unicodeRange, Buffer.from(woff2, 'base64').length]),
    [
      [LATIN, 40],
      ['U+2192', 8],
    ],
  );
});
