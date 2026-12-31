import type { MenuBarBotIcon, MenuBarIconImage } from '../lib/desktopContract';
import { PRESENCE_COLORS } from '../lib/themeTokens';

/** What a menu bar icon stands at, in points. */
const SIDE_PT = 20;
/** The least that side shows, in the glyph's own units, so a bare body is no larger than its neighbours. */
const MIN_SIDE = 50;
/** Around the glyph's shapes, for the width of their lines. */
const ROOM = 6;
/** Low on the face's right, clear of its ears, in the glyph's units. The ring keeps the two apart. */
const DOT = { x: 39, y: 38, radius: 7.5, ring: 3.5 };

/**
 * The bot's glyph as menu bar PNGs. Unmarked, it is a black template image that
 * macOS tints for light and dark menu bars. Marked, it returns non-template
 * light and dark variants so the unread dot stays blue on both.
 * The glyph has to be laid out, as what the bot wears decides where its middle is.
 */
export async function botIcon(glyph: SVGSVGElement, marked: boolean): Promise<MenuBarBotIcon> {
  if (!marked) return drawPair(glyph, 'black', null);
  const [light, dark] = await Promise.all([
    drawPair(glyph, 'black', PRESENCE_COLORS.light.blue),
    drawPair(glyph, 'white', PRESENCE_COLORS.dark.blue),
  ]);
  return { light, dark };
}

async function drawPair(
  glyph: SVGSVGElement,
  glyphColor: 'black' | 'white',
  dotColor: string | null,
): Promise<MenuBarIconImage> {
  const [x1, x2] = await Promise.all([
    draw(glyph, glyphColor, dotColor, 1),
    draw(glyph, glyphColor, dotColor, 2),
  ]);
  return { x1, x2 };
}

async function draw(
  glyph: SVGSVGElement,
  glyphColor: 'black' | 'white',
  dotColor: string | null,
  scale: number,
): Promise<string> {
  const pixels = SIDE_PT * scale;
  const box = glyph.getBBox();
  const side = Math.max(MIN_SIDE, box.width + ROOM, box.height + ROOM);
  const left = box.x + (box.width - side) / 2;
  const top = box.y + (box.height - side) / 2;
  // As an image it has no page around it to take a colour or a size from, and
  // ears that stand out of the glyph's own box would be cut off.
  const copy = glyph.cloneNode(true) as SVGSVGElement;
  copy.style.color = glyphColor;
  copy.setAttribute('viewBox', [left, top, side, side].join(' '));
  copy.setAttribute('width', String(pixels));
  copy.setAttribute('height', String(pixels));
  const image = new Image();
  const markup = new XMLSerializer().serializeToString(copy);
  image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(markup)}`;
  await image.decode();

  const canvas = document.createElement('canvas');
  canvas.width = pixels;
  canvas.height = pixels;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('The menu bar icon has no canvas to draw on.');
  context.drawImage(image, 0, 0, pixels, pixels);
  if (dotColor) {
    context.scale(pixels / side, pixels / side);
    context.translate(-left, -top);
    // A low body has less room under it than the dot takes.
    const x = Math.min(DOT.x, left + side - DOT.radius);
    const y = Math.min(DOT.y, top + side - DOT.radius);
    const disc = (radius: number) => {
      context.beginPath();
      context.arc(x, y, radius, 0, Math.PI * 2);
      context.fill();
    };
    context.globalCompositeOperation = 'destination-out';
    disc(DOT.radius + DOT.ring);
    context.globalCompositeOperation = 'source-over';
    context.fillStyle = dotColor;
    disc(DOT.radius);
  }
  return canvas.toDataURL('image/png');
}
