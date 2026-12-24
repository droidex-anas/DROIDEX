import { ditherLevel, falloff, smoothstep } from '../halftone';
import { CELL, cellsHigh, DOT } from './drift';
import { firHeight, leanAtRow, type Fir } from './fir';
import type { WinterPalette } from './palette';
import { SIGN_ROWS, signSpot, type SignSpot } from './sign';
import type { World } from './world';

// The light around a tree reaches this share of its height above the tip.
const HALO_ROOM = 0.45;
const SIGN_TONE = 4;
// How far the sign lights the snow around it, in px.
const SIGN_GLOW = 70;

/** Snow just under the surface, `depth` px down: bright at the crest, then soft. */
function snowTone(depth: number, dark: boolean): number {
  return dark
    ? 0.2 + 0.42 * Math.exp(-depth / 7) + 0.14 * Math.exp(-depth / 45)
    : 0.05 + 0.34 * Math.exp(-depth / 5) + 0.16 * Math.exp(-depth / 30);
}

/**
 * Draws the hill, the trees and the snow bank as halftone cells, one pixel of
 * the canvas to one px of the page. Only the stretch that changed is redrawn.
 */
export class GroundPainter {
  private readonly context: CanvasRenderingContext2D;
  private band = new ImageData(1, 1);
  private pixels = new Uint32Array(1);
  private top = 0;
  private rows = 0;

  constructor(private readonly canvas: HTMLCanvasElement) {
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Canvas 2D context is unavailable');
    this.context = context;
  }

  resize(world: World): void {
    const { width, height, bank } = world;
    this.canvas.width = width;
    this.canvas.height = height;
    const highest = Math.min(
      ...world.firs.map((fir) => fir.base - firHeight(fir) * (1 + HALO_ROOM)),
    );
    this.rows = Math.ceil((bank.base - Math.max(0, highest)) / CELL);
    this.top = bank.base - this.rows * CELL;
    this.band = new ImageData(width, this.rows * CELL);
    this.pixels = new Uint32Array(this.band.data.buffer);
  }

  paint(world: World, palette: WinterPalette): void {
    const { changed, width } = world;
    const from = Math.max(0, Math.floor(changed.from / CELL) * CELL);
    const to = Math.min(width, Math.ceil(changed.to / CELL) * CELL);
    changed.from = Infinity;
    changed.to = -Infinity;
    if (from >= to) return;
    for (let y = 0; y < this.band.height; y++)
      this.pixels.fill(0, y * width + from, y * width + to);
    this.paintBehind(world, palette, from, to);
    for (const fir of world.firs) this.paintFir(fir, palette, from, to);
    const sign = world.sign && signSpot(world, world.sign);
    this.paintBank(world, palette, sign, from, to);
    if (sign) this.paintSign(sign, palette, from, to);
    this.context.putImageData(this.band, 0, this.top, from, 0, to - from, this.band.height);
  }

  // One cell: a dot, and its gaps cleared of whatever stood behind it.
  private cell(x: number, y: number, color: number, from: number, to: number): void {
    const { width, height } = this.band;
    for (let dy = 0; dy < CELL; dy++) {
      if (y + dy < 0 || y + dy >= height) continue;
      const row = (y + dy) * width;
      for (let dx = 0; dx < CELL; dx++) {
        const at = x + dx;
        if (at < from || at >= to) continue;
        this.pixels[row + at] = dx < DOT && dy < DOT ? color : 0;
      }
    }
  }

  private paintBehind(world: World, palette: WinterPalette, from: number, to: number): void {
    const lit = world.firs.filter((fir) => fir.glow > 0);
    for (let x = from; x < to; x += CELL) {
      const col = x / CELL;
      const crest = this.rows - cellsHigh(world.hill[col]);
      for (let row = 0; row < this.rows; row++) {
        const y = this.top + row * CELL;
        if (row >= crest) {
          const tone = snowTone((row - crest) * CELL, palette.dark) * 0.5;
          const level = ditherLevel(tone, palette.snow.length, col, row);
          if (level > 0) this.cell(x, row * CELL, palette.snow[level - 1], from, to);
        }
        let halo = 0;
        for (const fir of lit) {
          const tall = firHeight(fir);
          const distance = Math.hypot(x - fir.x, (y - fir.base + tall * 0.45) * 0.8);
          halo += fir.glow * falloff(distance, tall * 0.8, 1.7);
        }
        const level = ditherLevel(halo * 0.24, palette.light.length, col, row);
        if (level > 0) this.cell(x, row * CELL, palette.light[level - 1], from, to);
      }
    }
  }

  private paintFir(fir: Fir, palette: WinterPalette, from: number, to: number): void {
    const { shape } = fir;
    const left = fir.x - ((shape.cols - 1) / 2) * CELL;
    if (left - CELL * 6 > to || left + (shape.cols + 6) * CELL < from) return;
    const top = fir.base - firHeight(fir) - this.top;
    for (let row = 0; row < shape.rows; row++) {
      const lean = leanAtRow(fir, row);
      for (let col = 0; col < shape.cols; col++) {
        const index = row * shape.cols + col;
        const bough = shape.boughs[index];
        if (bough < 0) continue;
        const snowy = shape.snow[index] > 0 && shape.clings[index] < fir.cover;
        let tone: number;
        if (palette.dark) tone = snowy ? shape.snow[index] * 0.8 : bough * 0.55;
        else tone = snowy ? 0.04 : 0.3 + (1 - bough) * 0.5;
        const level = ditherLevel(tone, palette.snow.length, col, row);
        const color = level > 0 ? palette.snow[level - 1] : 0;
        this.cell(left + col * CELL + lean, top + row * CELL, color, from, to);
      }
    }
    if (fir.glow > 0) this.paintLights(fir, palette, left, top, from, to);
  }

  private paintLights(
    fir: Fir,
    palette: WinterPalette,
    left: number,
    top: number,
    from: number,
    to: number,
  ): void {
    const { light } = palette;
    for (const { col, row, turn } of fir.shape.lights) {
      const on = smoothstep(turn * 0.8, turn * 0.8 + 0.2, fir.glow);
      if (on === 0) continue;
      const x = left + col * CELL + leanAtRow(fir, row);
      const y = top + row * CELL;
      const around = light[on < 1 ? 3 : 2];
      this.cell(x - CELL, y, around, from, to);
      this.cell(x + CELL, y, around, from, to);
      this.cell(x, y - CELL, around, from, to);
      this.cell(x, y + CELL, around, from, to);
      this.cell(x, y, light[4], from, to);
    }
  }

  private paintSign(sign: SignSpot, palette: WinterPalette, from: number, to: number): void {
    const { left, dot } = sign;
    const top = sign.top - this.top;
    const block = (x: number, y: number, side: number, color: number) => {
      for (let dy = 0; dy < side; dy += CELL)
        for (let dx = 0; dx < side; dx += CELL) this.cell(x + dx, y + dy, color, from, to);
    };
    // A dark edge first, so the digits read against the hill and the snow.
    for (const [col, row] of sign.dots)
      block(left + col * dot - CELL, top + row * dot - CELL, dot + CELL * 2, 0);
    for (const [col, row] of sign.dots)
      block(left + col * dot, top + row * dot, dot, palette.light[SIGN_TONE]);
  }

  private paintBank(
    world: World,
    palette: WinterPalette,
    sign: SignSpot | null,
    from: number,
    to: number,
  ): void {
    const { bank, firs } = world;
    const lit = firs.filter((fir) => fir.glow > 0);
    for (let x = from; x < to; x += CELL) {
      const col = x / CELL;
      const crest = this.rows - cellsHigh(bank.height[col]);
      for (let row = Math.max(0, crest); row < this.rows; row++) {
        const depth = (row - crest) * CELL;
        const y = this.top + row * CELL;
        let warmth = 0;
        for (const fir of lit) {
          const tall = firHeight(fir);
          const distance = Math.hypot(x - fir.x, (y - fir.base) * 1.9);
          warmth += fir.glow * falloff(distance, tall * 0.85, 1.3);
        }
        if (sign) {
          const half = (sign.cols * sign.dot) / 2;
          const beside = Math.max(0, Math.abs(x - sign.left - half) - half);
          const foot = sign.top + SIGN_ROWS * sign.dot;
          warmth += 0.8 * falloff(Math.hypot(beside, (y - foot) * 1.9), SIGN_GLOW, 1.3);
        }
        const tone = snowTone(depth, palette.dark) + Math.min(0.3, warmth * 0.22);
        const level = ditherLevel(tone, palette.snow.length, col, row);
        // A second, offset dither decides which dots the lights reach.
        const reached = ditherLevel(warmth * 0.8, 1, col + 3, row + 5) > 0;
        const tones = reached ? palette.light : palette.snow;
        this.cell(x, row * CELL, level > 0 ? tones[level - 1] : 0, from, to);
      }
    }
  }
}
