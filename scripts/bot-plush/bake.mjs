// Bakes every picture the app's bots are built from: node scripts/bot-plush/bake.mjs
// Writes src/components/bots/plush/{large,small}/*.webp and plush.json, which says
// where each picture goes on the avatar's 48-unit grid. Give names to bake only those.
/* global btoa, document, window -- page.evaluate() runs in the browser */
import { Buffer } from 'node:buffer';
import console from 'node:console';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { format, resolveConfig } from 'prettier';
import { HUES } from './colour.js';
import { openPlush } from './headless.mjs';
import { SHAPES, hatInsides, seats } from './rig.js';

const OUT = join(dirname(fileURLToPath(import.meta.url)), '../../src/components/bots/plush');

// Pixels per grid unit: the 272px welcome bot at 2x, and avatars up to 48px at 2x.
const SIZES = {
  large: { scale: 34 / 3, samples: 48, quality: 0.82 },
  small: { scale: 2, samples: 96, quality: 0.9 },
};

// Everything worn is drawn on the orb, then moved to each shape's own seat.
const WORN = {
  'bunny-ears': { head: 'bunny-ears', part: 'worn' },
  'cat-ears': { head: 'cat-ears', part: 'worn' },
  beanie: { head: 'beanie', part: 'worn' },
  cap: { head: 'cap', part: 'worn' },
  antenna: { head: 'antenna', part: 'worn' },
  'left-cup': { head: 'headphones', part: 'left-cup' },
  'right-cup': { head: 'headphones', part: 'right-cup' },
};

const plain = { shape: 'orb', hue: 'orange', eyes: 'dot', head: null, face: null, tilt: 0 };

/** One box per geometry: its pictures differ only in hue. */
const geometries = [
  ...Object.keys(SHAPES).map((shape) => ({
    name: shape,
    pictures: Object.keys(HUES).map((hue) => ({
      name: `${shape}-${hue}`,
      look: { ...plain, shape, hue },
      part: 'bare',
    })),
  })),
  ...Object.entries(WORN).map(([name, { head, part }]) => ({
    name,
    pictures: Object.keys(HUES).map((hue) => ({
      name: `${name}-${hue}`,
      look: { ...plain, hue, head },
      part,
    })),
  })),
  {
    name: 'sprout',
    pictures: [{ name: 'sprout', look: { ...plain, head: 'sprout' }, part: 'worn' }],
  },
  {
    name: 'santa-hat',
    pictures: [{ name: 'santa-hat', look: { ...plain, head: 'santa-hat' }, part: 'worn' }],
  },
  ...Object.keys(SHAPES).map((shape) => ({
    name: `band-${shape}`,
    pictures: [
      { name: `band-${shape}`, look: { ...plain, shape, head: 'headphones' }, part: 'band' },
    ],
  })),
];

const { browser, page } = await openPlush();
await page.evaluate(async () => {
  const { createPlush } = await import('./render.js');
  const plush = createPlush(document.createElement('canvas'));
  const cropped = document.createElement('canvas');
  const pen = cropped.getContext('2d', { willReadFrequently: true });

  /** The smallest whole-pixel box holding everything drawn. */
  function trim(size) {
    cropped.width = size;
    cropped.height = size;
    pen.drawImage(plush.canvas, 0, 0);
    const { data } = pen.getImageData(0, 0, size, size);
    let [left, top, right, bottom] = [size, size, 0, 0];
    for (let i = 3; i < data.length; i += 4) {
      if (data[i] < 3) continue;
      const pixel = (i - 3) / 4;
      const [x, y] = [pixel % size, Math.floor(pixel / size)];
      left = Math.min(left, x);
      right = Math.max(right, x + 1);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y + 1);
    }
    return { left, top, width: right - left, height: bottom - top };
  }

  window.bake = async ({ pictures, scale, samples, quality }) => {
    const height = 72;
    const size = Math.round(height * scale);
    const files = {};
    let box;
    for (const { name, look, part } of pictures) {
      const frame = { x: 0, y: 6, height };
      plush.draw({ look, part, frame, width: size, height: size, samples });
      box ??= trim(size);
      cropped.width = box.width;
      cropped.height = box.height;
      pen.drawImage(plush.canvas, -box.left, -box.top);
      const webp = await new Promise((done) => cropped.toBlob(done, 'image/webp', quality));
      const bytes = new Uint8Array(await webp.arrayBuffer());
      files[name] = btoa(bytes.reduce((text, byte) => text + String.fromCharCode(byte), ''));
    }
    // The frame's middle is 6 above the body's, which is the grid's middle: (24, 24).
    const unit = height / size;
    const round = (value) => Math.round(value * 100) / 100;
    return {
      files,
      box: {
        x: round(box.left * unit - height / 2 + 24),
        y: round(box.top * unit - height / 2 + 24 - 6),
        width: round(box.width * unit),
        height: round(box.height * unit),
      },
    };
  };
});

const only = process.argv.slice(2);
const places = join(OUT, 'plush.json');
const boxes =
  only.length > 0 ? JSON.parse(await readFile(places, 'utf8')).box : { large: {}, small: {} };
let total = 0;
for (const [size, { scale, samples, quality }] of Object.entries(SIZES)) {
  await mkdir(join(OUT, size), { recursive: true });
  for (const { name, pictures } of geometries) {
    if (only.length > 0 && !only.includes(name)) continue;
    const { files, box } = await page.evaluate((shot) => window.bake(shot), {
      pictures,
      scale,
      samples,
      quality,
    });
    boxes[size][name] = box;
    for (const [file, base64] of Object.entries(files)) {
      const bytes = Buffer.from(base64, 'base64');
      total += bytes.length;
      await writeFile(join(OUT, size, `${file}.webp`), bytes);
    }
  }
}
await browser.close();

const seat = Object.fromEntries(Object.keys(SHAPES).map((shape) => [shape, seats(shape)]));
const json = JSON.stringify({ box: boxes, seat, inside: hatInsides() });
await writeFile(places, await format(json, { ...(await resolveConfig(places)), parser: 'json' }));
console.log(`${Math.round(total / 1024)} KB`);
