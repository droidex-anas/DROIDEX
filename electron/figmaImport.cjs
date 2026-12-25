// Reads the Figma frame a link names through Figma's REST API and reduces it to
// the `FigmaBox` a canvas frame is seeded from (packages/protocol figma.ts).
// Vector shapes and icons are rendered by Figma as SVGs, and image fills are
// downloaded; both become this canvas's own images through the image importer.
// The fonts its text is set in come from Google Fonts.

const { MAX_IMAGE_BYTES } = require('./canvasImageImport.cjs');
const { imageMediaType } = require('./canvasPreviewAssets.cjs');
const { embedGoogleFonts } = require('./googleFonts.cjs');

const API = 'https://api.figma.com/v1';
const FIGMA_HOSTS = new Set(['figma.com', 'www.figma.com']);
const FILE_ROUTES = new Set(['design', 'file', 'proto']);
const MAX_NODES = 2000;
// The sidecar's FIGMA_LIMITS.maxDepth.
const MAX_DEPTH = 48;
const MAX_PICTURES = 200;
const MAX_IMAGES = 50;
const RENDER_BATCH = 50;
const DOWNLOADS_AT_ONCE = 8;

const FRAME_TYPES = new Set([
  'FRAME',
  'COMPONENT',
  'COMPONENT_SET',
  'INSTANCE',
  'SECTION',
  'GROUP',
]);
const SHAPE_TYPES = new Set(['RECTANGLE', 'ELLIPSE']);
const VECTOR_TYPES = new Set(['VECTOR', 'BOOLEAN_OPERATION', 'STAR', 'LINE', 'REGULAR_POLYGON']);
const FIXED = { width: 'fixed', height: 'fixed' };
const TEXT_SIZING = {
  WIDTH_AND_HEIGHT: { width: 'hug', height: 'hug' },
  HEIGHT: { width: 'fixed', height: 'hug' },
};
const CONSTRAINTS = {
  LEFT: 'start',
  TOP: 'start',
  RIGHT: 'end',
  BOTTOM: 'end',
  CENTER: 'center',
  LEFT_RIGHT: 'stretch',
  TOP_BOTTOM: 'stretch',
  SCALE: 'scale',
};

class FigmaImportError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

const invalid = (message) => new FigmaImportError('invalid_input', message);

/**
 * The file and node a Figma link names, or null when the text is no Figma
 * file link. A branch link reads the branch.
 */
function parseFigmaLink(text) {
  let url;
  try {
    url = new URL(text.trim());
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || !FIGMA_HOSTS.has(url.hostname)) return null;
  const segments = url.pathname.split('/').filter(Boolean);
  if (!FILE_ROUTES.has(segments[0]) || !segments[1]) return null;
  const fileKey = segments[2] === 'branch' && segments[3] ? segments[3] : segments[1];
  if (!/^[A-Za-z0-9]+$/.test(fileKey)) return null;
  const nodeParam = url.searchParams.get('node-id');
  const nodeId = nodeParam && /^\d+[-:]\d+$/.test(nodeParam) ? nodeParam.replace('-', ':') : null;
  return { fileKey, nodeId, link: url.toString() };
}

/**
 * `importImage(name, bytes)` makes bytes this canvas's image and returns its
 * owned asset. `fetch` reads Google Fonts too. Returns the protocol's `FigmaImport`.
 */
async function readFigmaFrame({ token, link, importImage, fetch: request, signal }) {
  const parsed = typeof link === 'string' ? parseFigmaLink(link) : null;
  if (!parsed) throw invalid('Paste a link to a Figma design file.');
  if (!parsed.nodeId)
    throw invalid(
      'Link to a frame: in Figma, right-click the frame and choose Copy link to selection.',
    );
  if (!token)
    throw new FigmaImportError('missing_token', 'Connect Figma first: paste your Figma token.');
  const { fileKey, nodeId } = parsed;

  const api = async (path) => {
    const response = await call(request, `${API}${path}`, {
      headers: { 'X-Figma-Token': token },
      signal,
    });
    if (response.status === 403)
      throw new FigmaImportError(
        'unauthorized',
        'Figma refused the saved token. Paste a new one that can read file content.',
      );
    if (response.status === 404)
      throw invalid('Figma can’t find that file, or your token’s account can’t open it.');
    if (response.status === 429)
      throw new FigmaImportError(
        'rate_limited',
        'Figma is limiting requests. Try again in a minute.',
      );
    if (!response.ok) throw unreachable();
    return response.json();
  };

  const nodes = await api(`/files/${fileKey}/nodes?ids=${encodeURIComponent(nodeId)}`);
  const linked = nodes?.nodes?.[nodeId]?.document;
  if (!linked) throw invalid('Figma can’t find that frame. Copy its link again.');
  const document = linked.type === 'CANVAS' ? onlyFrame(linked) : linked;
  if (!FRAME_TYPES.has(document.type) || !document.absoluteBoundingBox)
    throw invalid('Link to a frame, component or group, not a single layer.');

  const plan = { nodes: 0, pictures: new Map(), imageRefs: new Set() };
  collect(document, plan, 1);

  const pictureAssets = new Map();
  const ids = [...plan.pictures.keys()];
  for (let start = 0; start < ids.length; start += RENDER_BATCH) {
    const batch = ids.slice(start, start + RENDER_BATCH);
    const rendered = await api(
      `/images/${fileKey}?ids=${encodeURIComponent(batch.join(','))}&format=svg`,
    );
    for await (const [id, svg] of downloads(request, batch, rendered?.images, signal))
      pictureAssets.set(id, (await importImage('figma.svg', svg)).assetId);
  }

  const imageAssets = new Map();
  if (plan.imageRefs.size > 0) {
    const fills = await api(`/files/${fileKey}/images`);
    const refs = [...plan.imageRefs];
    for await (const [ref, bytes] of downloads(request, refs, fills?.meta?.images, signal)) {
      const extension = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' }[
        imageMediaType(bytes)
      ];
      // A GIF, or a picture past the canvas's image limit, is left out of the
      // frame rather than failing it.
      if (!extension) continue;
      imageAssets.set(ref, (await importImage(`figma.${extension}`, bytes)).assetId);
    }
  }

  const root = reduce(document, null, { pictureAssets, imageAssets });
  const { fonts, missing } = await embedGoogleFonts(textFaces(root), request, signal);
  return { link: parsed.link, root, fonts, missingFonts: missing };
}

// A page link (Figma's default node-id=0-1) names its one frame, when it has just one.
function onlyFrame(page) {
  const frames = (page.children ?? []).filter(
    (child) => visible(child) && FRAME_TYPES.has(child.type),
  );
  if (frames.length === 1) return frames[0];
  throw invalid(
    frames.length === 0
      ? 'That page has no frames to import.'
      : 'That link points at a whole page. In Figma, right-click one frame and choose Copy link to selection.',
  );
}

function visible(node) {
  return node.visible !== false && node.absoluteBoundingBox;
}

/** A vector layer, or a frame holding nothing but vectors (an icon), drawn as one picture. */
function isPicture(node) {
  if (VECTOR_TYPES.has(node.type)) return true;
  if (!FRAME_TYPES.has(node.type) || hasImageFill(node)) return false;
  const shown = (node.children ?? []).filter(visible);
  return shown.length > 0 && shown.every(isPicture);
}

function hasImageFill(node) {
  return (node.fills ?? []).some((paint) => paint.visible !== false && paint.type === 'IMAGE');
}

function collect(node, plan, depth) {
  plan.nodes += 1;
  if (plan.nodes > MAX_NODES)
    throw invalid(`That frame has more than ${String(MAX_NODES)} layers. Import a smaller frame.`);
  if (depth > MAX_DEPTH)
    throw invalid(
      `That frame nests layers more than ${String(MAX_DEPTH)} deep. Import a smaller frame.`,
    );
  if (depth > 1 && isPicture(node)) {
    plan.pictures.set(node.id, true);
    if (plan.pictures.size > MAX_PICTURES)
      throw invalid(`That frame has more than ${String(MAX_PICTURES)} icons and vector shapes.`);
    return;
  }
  for (const paint of node.fills ?? [])
    if (paint.visible !== false && paint.type === 'IMAGE' && paint.imageRef)
      plan.imageRefs.add(paint.imageRef);
  if (plan.imageRefs.size > MAX_IMAGES)
    throw invalid(`That frame has more than ${String(MAX_IMAGES)} images.`);
  for (const child of node.children ?? []) if (visible(child)) collect(child, plan, depth + 1);
}

/** `parent` is the box and auto layout the node sits in, or null for the frame itself. */
function reduce(node, parent, assets) {
  const box = node.absoluteBoundingBox;
  const absolute = node.layoutPositioning === 'ABSOLUTE';
  const base = {
    name: String(node.name ?? '').slice(0, 200),
    x: parent ? box.x - parent.box.x : 0,
    y: parent ? box.y - parent.box.y : 0,
    width: box.width,
    height: box.height,
    absolute,
    sizing: sizingOf(node, parent?.layout ?? null),
    constraints: parent && (parent.layout === null || absolute) ? constraints(node) : null,
    opacity: node.opacity ?? 1,
  };
  if (assets.pictureAssets.has(node.id))
    return { ...base, kind: 'picture', assetId: assets.pictureAssets.get(node.id) };
  if (node.type === 'TEXT') return { ...base, kind: 'text', ...text(node) };

  const layout = autoLayout(node);
  const children = [];
  for (const child of node.children ?? []) {
    if (!visible(child)) continue;
    // A vector Figma rendered nothing for is dropped with it.
    if (isPicture(child) && !assets.pictureAssets.has(child.id)) continue;
    children.push(reduce(child, { box, layout }, assets));
  }
  return {
    ...base,
    kind: 'box',
    layout,
    fills: (node.fills ?? []).flatMap((paint) => fill(paint, box, assets.imageAssets)),
    stroke: stroke(node),
    radius: node.type === 'ELLIPSE' ? 'full' : corners(node),
    shadows: (node.effects ?? []).flatMap(shadow),
    clips: node.clipsContent === true,
    children: SHAPE_TYPES.has(node.type) ? [] : children,
  };
}

// Text outside an auto layout sizes by its auto resize; Figma names the
// sizing of auto layout children and frames itself.
function sizingOf(node, parentLayout) {
  if (node.type === 'TEXT' && !parentLayout)
    return TEXT_SIZING[node.style?.textAutoResize] ?? FIXED;
  const { layoutSizingHorizontal: width, layoutSizingVertical: height } = node;
  if (width && height) return { width: sizing(width), height: sizing(height) };
  return parentLayout ? FIXED : null;
}

function sizing(value) {
  if (value === 'FILL') return 'fill';
  if (value === 'HUG') return 'hug';
  return 'fixed';
}

function constraints(node) {
  return {
    horizontal: CONSTRAINTS[node.constraints?.horizontal] ?? 'start',
    vertical: CONSTRAINTS[node.constraints?.vertical] ?? 'start',
  };
}

function autoLayout(node) {
  if (node.layoutMode !== 'HORIZONTAL' && node.layoutMode !== 'VERTICAL') return null;
  return {
    direction: node.layoutMode === 'HORIZONTAL' ? 'row' : 'column',
    gap: node.primaryAxisAlignItems === 'SPACE_BETWEEN' ? 0 : (node.itemSpacing ?? 0),
    padding: [
      node.paddingTop ?? 0,
      node.paddingRight ?? 0,
      node.paddingBottom ?? 0,
      node.paddingLeft ?? 0,
    ],
    justify:
      { CENTER: 'center', MAX: 'end', SPACE_BETWEEN: 'between' }[node.primaryAxisAlignItems] ??
      'start',
    align:
      { CENTER: 'center', MAX: 'end', BASELINE: 'baseline' }[node.counterAxisAlignItems] ?? 'start',
    wrap: node.layoutWrap === 'WRAP',
  };
}

function fill(paint, box, imageAssets) {
  if (paint.visible === false) return [];
  const opacity = paint.opacity ?? 1;
  if (paint.type === 'SOLID') return [{ kind: 'solid', color: hex(paint.color, opacity) }];
  if (paint.type === 'GRADIENT_LINEAR' && paint.gradientHandlePositions?.length >= 2) {
    const [from, to] = paint.gradientHandlePositions;
    const dx = (to.x - from.x) * box.width;
    const dy = (to.y - from.y) * box.height;
    return [
      {
        kind: 'linear',
        angle: (Math.atan2(dx, -dy) * 180) / Math.PI,
        stops: paint.gradientStops.slice(0, 16).map((stop) => ({
          color: hex(stop.color, opacity),
          position: Math.min(1, Math.max(0, stop.position)),
        })),
      },
    ];
  }
  if (paint.type === 'IMAGE' && imageAssets.has(paint.imageRef))
    return [
      {
        kind: 'image',
        assetId: imageAssets.get(paint.imageRef),
        // Figma's TILE repeats the picture; the frame stretches it like FILL.
        fit: paint.scaleMode === 'FIT' ? 'contain' : 'cover',
        opacity,
      },
    ];
  return [];
}

function stroke(node) {
  const paint = (node.strokes ?? []).find(
    (each) => each.visible !== false && each.type === 'SOLID',
  );
  if (!paint || !(node.strokeWeight > 0)) return null;
  return {
    color: hex(paint.color, paint.opacity ?? 1),
    weight: node.strokeWeight,
    align: { INSIDE: 'inside', OUTSIDE: 'outside' }[node.strokeAlign] ?? 'center',
  };
}

function corners(node) {
  if (Array.isArray(node.rectangleCornerRadii) && node.rectangleCornerRadii.length === 4)
    return node.rectangleCornerRadii.map((radius) => Math.max(0, radius));
  const radius = Math.max(0, node.cornerRadius ?? 0);
  return [radius, radius, radius, radius];
}

function shadow(effect) {
  if (effect.visible === false) return [];
  if (effect.type !== 'DROP_SHADOW' && effect.type !== 'INNER_SHADOW') return [];
  return [
    {
      inset: effect.type === 'INNER_SHADOW',
      x: effect.offset?.x ?? 0,
      y: effect.offset?.y ?? 0,
      blur: Math.max(0, effect.radius ?? 0),
      spread: effect.spread ?? 0,
      color: hex(effect.color, 1),
    },
  ];
}

function text(node) {
  const style = node.style ?? {};
  const paint = (node.fills ?? []).find((each) => each.visible !== false && each.type === 'SOLID');
  const family = String(style.fontFamily ?? '')
    .replace(/[^A-Za-z0-9 -]/g, '')
    .trim()
    .slice(0, 80);
  return {
    characters: String(node.characters ?? ''),
    color: paint ? hex(paint.color, paint.opacity ?? 1) : null,
    fontFamily: family || 'sans-serif',
    fontWeight: Math.round(style.fontWeight ?? 400),
    fontSize: style.fontSize ?? 16,
    italic: style.italic === true,
    // Figma gives the pixels for every unit, its auto line height included.
    lineHeight: style.lineHeightPx > 0 ? style.lineHeightPx : null,
    letterSpacing: style.letterSpacing ?? 0,
    align:
      { CENTER: 'center', RIGHT: 'right', JUSTIFIED: 'justify' }[style.textAlignHorizontal] ??
      'left',
    textCase: { UPPER: 'upper', LOWER: 'lower', TITLE: 'title' }[style.textCase] ?? 'none',
    decoration:
      { UNDERLINE: 'underline', STRIKETHROUGH: 'strikethrough' }[style.textDecoration] ?? 'none',
  };
}

/** Each family, weight and style the frame's text is set in, with the characters set in it. */
function textFaces(root) {
  const faces = new Map();
  const walk = (node) => {
    if (node.kind === 'box') node.children.forEach(walk);
    // Reduce names this generic family when Figma's name had no usable character.
    if (node.kind !== 'text' || node.characters === '' || node.fontFamily === 'sans-serif') return;
    // The weight figmaJsx draws: the nearest hundred.
    const weight = Math.min(900, Math.max(100, Math.round(node.fontWeight / 100) * 100));
    const key = `${node.fontFamily} ${String(weight)} ${String(node.italic)}`;
    const face = faces.get(key) ?? {
      family: node.fontFamily,
      weight,
      italic: node.italic,
      characters: '',
    };
    face.characters += node.characters;
    faces.set(key, face);
  };
  walk(root);
  return [...faces.values()];
}

/** `#rrggbb`, with an alpha byte only when the colour is not opaque. */
function hex(color, opacity) {
  const channel = (value) =>
    Math.round(Math.min(1, Math.max(0, value)) * 255)
      .toString(16)
      .padStart(2, '0');
  const alpha = (color.a ?? 1) * opacity;
  return `#${channel(color.r)}${channel(color.g)}${channel(color.b)}${alpha < 1 ? channel(alpha) : ''}`;
}

// Each key's file, in order. A key with no address (an empty vector renders
// nothing) or with a huge file is left out.
async function* downloads(request, keys, urls, signal) {
  for (let start = 0; start < keys.length; start += DOWNLOADS_AT_ONCE) {
    const batch = keys.slice(start, start + DOWNLOADS_AT_ONCE);
    const files = await Promise.all(
      batch.map((key) =>
        typeof urls?.[key] === 'string' ? download(request, urls[key], signal) : null,
      ),
    );
    for (const [index, key] of batch.entries())
      if (files[index] !== null) yield [key, files[index]];
  }
}

/** The response's bytes, or null once they pass the canvas's image limit. */
async function download(request, url, signal) {
  const response = await call(request, url, { signal });
  if (!response.ok || !response.body) throw unreachable();
  const chunks = [];
  let size = 0;
  try {
    // Read as it streams, so a huge file is dropped before it fills memory.
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > MAX_IMAGE_BYTES) return null;
      chunks.push(chunk);
    }
  } catch (error) {
    if (signal?.aborted) throw error;
    throw unreachable();
  }
  return Buffer.concat(chunks);
}

async function call(request, url, init) {
  try {
    return await request(url, init);
  } catch (error) {
    if (init.signal?.aborted) throw error;
    throw unreachable();
  }
}

function unreachable() {
  return new FigmaImportError(
    'unreachable',
    'DROIDEX couldn’t reach Figma. Check your connection and try again.',
  );
}

module.exports = { parseFigmaLink, readFigmaFrame, FigmaImportError };
