// The Google Fonts faces a Figma frame's text is set in, as WOFF2 data the
// canvas preview loads without a network. Google splits each face into script
// subsets; a face keeps the Latin one and any other its own text needs. A
// family Google does not serve, or that will not fit the frame's source, is
// reported missing rather than failing the import.

const CSS_API = 'https://fonts.googleapis.com/css2';
// Google picks the font format by browser; this one is served WOFF2.
const USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
// A family's faces share one stylesheet, which base64 makes a third larger,
// under the canvas's 256 KiB file limit; together they leave main.tsx room
// under the 1 MiB a design's source may hold.
const MAX_FAMILY_BYTES = 180 * 1024;
const MAX_FONT_BYTES = 540 * 1024;
// figmaSchema's bound on a seed's font files.
const MAX_FONTS = 32;
// Past this many families a frame is a type specimen; the rest fall back
// without asking Google for them.
const MAX_FAMILIES = 12;
const FONT_FACE = /@font-face\s*{([^}]*)}/g;
const WOFF2_SOURCE =
  /src:\s*url\((https:\/\/fonts\.gstatic\.com\/[^)\s]+)\)\s*format\(['"]woff2['"]\)/;
const UNICODE_RANGE = /unicode-range:\s*([^;]+);/;
const LATIN_A = 0x41;

/**
 * `faces` lists each `{ family, weight, italic, characters }` the frame's text
 * is set in. Returns the protocol's `FigmaFont`s and the families left out.
 */
async function embedGoogleFonts(faces, request, signal) {
  const families = Map.groupBy(faces, (face) => face.family);
  const fonts = [];
  const missing = [];
  let budget = MAX_FONT_BYTES;
  let asked = 0;
  for (const [family, familyFaces] of families) {
    if (asked === MAX_FAMILIES || fonts.length === MAX_FONTS) {
      missing.push(family);
      continue;
    }
    asked += 1;
    let embedded = [];
    try {
      embedded = await familyFonts(family, familyFaces, request, signal);
    } catch (error) {
      if (signal?.aborted) throw error;
      console.warn(`[figma] Could not fetch ${family} from Google Fonts:`, error);
    }
    const size = embedded.reduce((sum, font) => sum + font.bytes.length, 0);
    if (
      embedded.length === 0 ||
      size > MAX_FAMILY_BYTES ||
      size > budget ||
      fonts.length + embedded.length > MAX_FONTS
    ) {
      missing.push(family);
      continue;
    }
    budget -= size;
    for (const { bytes, ...font } of embedded)
      fonts.push({ ...font, woff2: bytes.toString('base64') });
  }
  return { fonts, missing };
}

/** The family's files its faces need, one per file, with the weights each draws. */
async function familyFonts(family, faces, request, signal) {
  const listed = await Promise.all(faces.map((face) => faceSubsets(face, request, signal)));
  const files = new Map();
  for (const subset of listed.flat()) {
    const key = `${String(subset.italic)} ${subset.url}`;
    const known = files.get(key);
    if (known)
      known.weight = [
        Math.min(known.weight[0], subset.weight),
        Math.max(known.weight[1], subset.weight),
      ];
    else files.set(key, { ...subset, weight: [subset.weight, subset.weight] });
  }
  const fonts = [];
  for (const { url, italic, weight, unicodeRange } of files.values()) {
    const bytes = await download(request, url, signal);
    // A family missing a file would set some of its text in another font.
    if (!bytes) return [];
    fonts.push({ family, italic, weight, unicodeRange, bytes });
  }
  return fonts;
}

/** The subsets Google lists for one face that its text, or Latin, needs; none when Google lacks the face. */
async function faceSubsets({ family, weight, italic, characters }, request, signal) {
  const query = `${encodeURIComponent(family).replace(/%20/g, '+')}:ital,wght@${italic ? 1 : 0},${String(weight)}`;
  const response = await request(`${CSS_API}?family=${query}`, {
    headers: { 'User-Agent': USER_AGENT },
    signal,
  });
  if (!response.ok) return [];
  const css = await response.text();
  const needed = [LATIN_A, ...[...characters].map((character) => character.codePointAt(0))];
  const rules = [...css.matchAll(FONT_FACE)].map(([, rule]) => ({
    url: WOFF2_SOURCE.exec(rule)?.[1],
    unicodeRange: UNICODE_RANGE.exec(rule)?.[1].trim() ?? 'U+0-10FFFF',
  }));
  const subsets = rules
    .filter(({ url, unicodeRange }) => url && covers(unicodeRange, needed))
    .map(({ url, unicodeRange }) => ({ url, italic, weight, unicodeRange }));
  // Google's subsets leave out some characters the family draws, such as →.
  // Those come in one more file cut to just them.
  const unlisted = [...new Set(needed)].filter(
    (point) => point > 0x20 && !rules.some(({ unicodeRange }) => covers(unicodeRange, [point])),
  );
  if (unlisted.length === 0) return subsets;
  const text = encodeURIComponent(String.fromCodePoint(...unlisted));
  const extra = await request(`${CSS_API}?family=${query}&text=${text}`, {
    headers: { 'User-Agent': USER_AGENT },
    signal,
  });
  const url = extra.ok ? WOFF2_SOURCE.exec(await extra.text())?.[1] : undefined;
  if (!url) return subsets;
  const unicodeRange = unlisted.map((point) => `U+${point.toString(16).toUpperCase()}`).join(', ');
  return [...subsets, { url, italic, weight, unicodeRange }];
}

function covers(unicodeRange, codePoints) {
  const spans = unicodeRange.split(',').map((span) => {
    const [from, to = from] = span.trim().slice('U+'.length).split('-');
    return [Number.parseInt(from, 16), Number.parseInt(to, 16)];
  });
  return codePoints.some((point) => spans.some(([from, to]) => point >= from && point <= to));
}

async function download(request, url, signal) {
  const response = await request(url, { headers: { 'User-Agent': USER_AGENT }, signal });
  if (!response.ok) return null;
  const bytes = Buffer.from(await response.arrayBuffer());
  return bytes.length <= MAX_FAMILY_BYTES && bytes.toString('ascii', 0, 4) === 'wOF2'
    ? bytes
    : null;
}

module.exports = { embedGoogleFonts };
