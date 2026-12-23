// What browser_screenshot returns: one image of the viewport, the full page, a
// ref or a region, at one image pixel per CSS pixel unless the long edge would
// pass 1568, with the geometry stated so a point in the image converts
// exactly. Sensitive fields are painted over here, in main, so the page the
// user sees is never touched; the capture fails rather than leak one.

const { framePainted } = require('./browserFrames.cjs');

const MAX_EDGE = 1568;
// The most a full page is shrunk: below this its text cannot be read, so a
// longer page is cut instead.
const MIN_FULL_PAGE_SCALE = 0.5;
const JPEG_QUALITY = 80;
const REF_PADDING = 8;
const MASK_PADDING = 2;
// Opaque mid grey, in the bitmap's BGRA order.
const MASK_PIXEL = Buffer.from([0x80, 0x80, 0x80, 0xff]);
// A page that is not being drawn never answers a capture: with the screen
// asleep or locked nothing is composited. The agent is told soon, so it can
// read the page instead of waiting out its whole request.
const CAPTURE_MS = 6_000;
const NOT_DRAWN =
  'The page gave no picture, which happens while the screen is asleep or locked; no screenshot was taken. Read the page with browser_read_page or browser_read_text instead.';

function createBrowserScreenshot({ reading, nativeImage, redactUrl }) {
  // Guests with a capture the page never answered. Chromium changes the page's
  // size for a capture and puts it back only when the capture ends, so no
  // second one is sent on top of one still in flight.
  const unanswered = new WeakSet();

  async function take(contents, entry, options = {}) {
    for (let attempt = 0; attempt < 2; attempt++) {
      const shot = await reading.withPage(contents, (dbg) =>
        attemptShot(dbg, contents, entry, options),
      );
      if (shot) return shot;
    }
    throw new Error('The page kept changing while it was captured; no screenshot was taken.');
  }

  // Undefined when the page moved, navigated or changed its fields between
  // the mask and the capture.
  async function attemptShot(dbg, contents, entry, options) {
    // Checked when the page's turn comes: a capture queued behind one that
    // then went unanswered must not be sent either.
    if (unanswered.has(contents)) throw new Error(NOT_DRAWN);
    // A ref is scrolled into view only while the caller still waits, and only
    // for a sidecar run that is still running.
    const notLate = () => {
      if (Date.now() >= options.startBy || options.runEnded?.())
        throw new Error('The browser page did not finish in time.');
    };
    const box = options.ref ? await reading.refBox(dbg, entry, options.ref, notLate) : undefined;
    // CDP redraws the top frame before it copies; a cross-site frame the ref
    // was just scrolled inside has to paint on its own first.
    if (box?.sessionId && !(await framePainted(dbg, box.sessionId)))
      throw new Error('The frame did not paint in time; no screenshot was taken.');
    const view = await viewOf(dbg);
    // A design pick is captured on the page and at the scroll it was made on,
    // so its picture never shows something else under its box.
    if (options.at && !viewedAt(view, options.at))
      throw new Error('The page moved before the pick was captured.');
    const clip = clipFor(view, options, box);
    const masks = await masksFor(dbg, view, options);
    const fitted = Math.min(1, MAX_EDGE / Math.max(clip.width, clip.height));
    const { image: captured, scale } = await capture(dbg, contents, view, clip, fitted, options);
    const after = await viewOf(dbg);
    if (after.key !== view.key) return undefined;
    if (JSON.stringify(await masksFor(dbg, after, options)) !== JSON.stringify(masks))
      return undefined;
    const image = masks.length ? paint(nativeImage, captured, masks, clip, scale) : captured;
    const png = options.format === 'png';
    const { width, height } = image.getSize();
    return {
      image: (png ? image.toPNG() : image.toJPEG(JPEG_QUALITY)).toString('base64'),
      mimeType: png ? 'image/png' : 'image/jpeg',
      text: `${geometry(options, clip, scale, view, width, height)}\n${footer(contents)}`,
      // The rectangle the image shows, in CSS pixels, once cut to the viewport.
      clip,
    };
  }

  // The image and its pixels per CSS pixel. CDP redraws the page before it
  // copies it, so the image matches the DOM the masks were read from (a copy
  // of the composited surface can still show the frame before a scroll).
  // Clips are in page coordinates, at CSS size; only the full page renders
  // beyond the viewport, in parts no taller than the page is drawn, since a
  // taller picture starts over from the top.
  async function capture(dbg, contents, view, clip, scale, options) {
    if (options.at) return captureShown(dbg, contents, view, clip);
    const origin = options.fullPage ? { x: 0, y: 0 } : { x: view.pageX, y: view.pageY };
    const tallest = (view.height * view.dpr) / scale;
    const parts = [];
    for (let top = 0; top < clip.height; top += tallest) {
      const part = {
        x: origin.x + clip.x,
        y: origin.y + clip.y + top,
        width: clip.width,
        height: Math.min(tallest, clip.height - top),
        scale: scale / view.dpr,
      };
      const captured = dbg
        .sendCommand('Page.captureScreenshot', {
          format: 'png',
          captureBeyondViewport: Boolean(options.fullPage),
          clip: part,
        })
        .then(({ data }) => nativeImage.createFromBuffer(Buffer.from(data, 'base64')));
      parts.push(await inTime(contents, captured));
    }
    return { image: parts.length > 1 ? stack(nativeImage, parts) : parts[0], scale };
  }

  // A design pick is copied from the frame the pane already shows: CDP's
  // capture draws the whole page at the clip's offset and scale for a frame,
  // which the user sees as the page flashing on every pick and stroke. Once
  // the page has painted twice, that frame holds the DOM the masks came from.
  async function captureShown(dbg, contents, view, clip) {
    // A pinch-zoomed page is not drawn at its CSS size; its masks would miss.
    if (view.zoom !== 1) throw new Error('The page is zoomed; no screenshot was taken.');
    if (!(await framePainted(dbg))) throw new Error(NOT_DRAWN);
    const image = await inTime(contents, contents.capturePage(clip));
    if (image.isEmpty()) throw new Error(NOT_DRAWN);
    return { image, scale: image.getSize().width / clip.width };
  }

  async function inTime(contents, captured) {
    let timer;
    const late = new Promise((_, reject) => {
      timer = setTimeout(() => {
        // The capture left waiting ends on its own once the page draws again.
        unanswered.add(contents);
        const answered = () => unanswered.delete(contents);
        captured.then(answered, answered);
        reject(new Error(NOT_DRAWN));
      }, CAPTURE_MS);
    });
    return Promise.race([captured, late]).finally(() => clearTimeout(timer));
  }

  async function masksFor(dbg, view, options) {
    const boxes = await reading.sensitiveBoxes(dbg);
    // Full-page clips are in page coordinates; the boxes are in the viewport's.
    const shift = options.fullPage ? { x: view.pageX, y: view.pageY } : { x: 0, y: 0 };
    return boxes.map((box) => ({
      x: Math.round(box.x + shift.x - MASK_PADDING),
      y: Math.round(box.y + shift.y - MASK_PADDING),
      width: Math.round(box.width + MASK_PADDING * 2),
      height: Math.round(box.height + MASK_PADDING * 2),
    }));
  }

  function footer(contents) {
    return `[${contents.getTitle() || 'Untitled'} · ${redactUrl(contents.getURL())}]`;
  }

  return { take };
}

async function viewOf(dbg) {
  const metrics = await dbg.sendCommand('Page.getLayoutMetrics');
  const css = metrics.cssVisualViewport;
  const { frameTree } = await dbg.sendCommand('Page.getFrameTree');
  return {
    width: Math.floor(css.clientWidth),
    height: Math.floor(css.clientHeight),
    pageX: css.pageX,
    pageY: css.pageY,
    dpr: metrics.visualViewport.clientWidth / css.clientWidth || 1,
    zoom: css.zoom ?? 1,
    contentWidth: Math.ceil(metrics.cssContentSize.width),
    contentHeight: Math.ceil(metrics.cssContentSize.height),
    url: frameTree.frame.url,
    key: `${frameTree.frame.loaderId}:${frameTree.frame.url}:${css.pageX}:${css.pageY}:${css.clientWidth}:${css.clientHeight}`,
  };
}

// The view is of the picked document (onPickedPage, read once the view is),
// at its URL (CDP leaves out the fragment) and scroll.
function viewedAt(view, { url, scroll, onPickedPage }) {
  return (
    onPickedPage() &&
    view.url === String(url).split('#')[0] &&
    Math.round(view.pageX) === scroll?.x &&
    Math.round(view.pageY) === scroll?.y
  );
}

// The captured rectangle in CSS pixels: the viewport, the page, or a crop of
// the viewport, rounded out to whole pixels.
function clipFor(view, options, box) {
  if (options.fullPage) {
    const most = MAX_EDGE / MIN_FULL_PAGE_SCALE;
    return { x: 0, y: 0, width: view.contentWidth, height: Math.min(most, view.contentHeight) };
  }
  const wanted = box
    ? {
        x: box.x - REF_PADDING,
        y: box.y - REF_PADDING,
        width: box.width + REF_PADDING * 2,
        height: box.height + REF_PADDING * 2,
      }
    : (options.region ?? { x: 0, y: 0, width: view.width, height: view.height });
  const x = Math.max(0, Math.floor(wanted.x));
  const y = Math.max(0, Math.floor(wanted.y));
  const right = Math.min(view.width, Math.ceil(wanted.x + wanted.width));
  const bottom = Math.min(view.height, Math.ceil(wanted.y + wanted.height));
  if (right - x < 1 || bottom - y < 1)
    throw new Error('That region is outside the visible page; scroll to it or pass a ref.');
  return { x, y, width: right - x, height: bottom - y };
}

// Images of one width, one below the other.
function stack(nativeImage, images) {
  const sizes = images.map((image) => image.getSize());
  return nativeImage.createFromBitmap(Buffer.concat(images.map((image) => image.toBitmap())), {
    width: sizes[0].width,
    height: sizes.reduce((total, { height }) => total + height, 0),
  });
}

// Fills each mask with flat grey in the image's own pixels.
function paint(nativeImage, image, masks, clip, scale) {
  const { width, height } = image.getSize();
  const pixels = image.toBitmap();
  for (const mask of masks) {
    const left = Math.max(0, Math.floor((mask.x - clip.x) * scale));
    const top = Math.max(0, Math.floor((mask.y - clip.y) * scale));
    const right = Math.min(width, Math.ceil((mask.x + mask.width - clip.x) * scale));
    const bottom = Math.min(height, Math.ceil((mask.y + mask.height - clip.y) * scale));
    for (let row = top; row < bottom; row++) {
      const start = (row * width + left) * 4;
      if (right > left) pixels.fill(MASK_PIXEL, start, start + (right - left) * 4);
    }
  }
  return nativeImage.createFromBitmap(pixels, { width, height });
}

function shotOf(options, clip, view) {
  if (options.fullPage)
    return clip.height < view.contentHeight
      ? `the top of the page, which is ${view.contentHeight} CSS px high (scroll on for the rest)`
      : 'the full page';
  if (options.ref) return options.ref;
  return options.region ? 'a region' : 'the viewport';
}

function geometry(options, clip, scale, view, width, height) {
  const what = shotOf(options, clip, view);
  const ratio = Number(scale.toFixed(4));
  const origin = clip.x || clip.y ? `(${clip.x}, ${clip.y}) + ` : '';
  const convert =
    ratio === 1 && !origin
      ? '1 image px per CSS px'
      : `CSS point = ${origin}image point${ratio === 1 ? '' : ` ÷ ${ratio}`}`;
  return `Screenshot of ${what}: ${width}×${height} px for ${clip.width}×${clip.height} CSS px at (${clip.x}, ${clip.y}); ${convert}. Viewport ${view.width}×${view.height} CSS px.`;
}

module.exports = { createBrowserScreenshot };
