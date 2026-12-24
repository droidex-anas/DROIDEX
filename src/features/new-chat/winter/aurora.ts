import { calm, ditherField, fbm, smoothstep, type ArtGrid } from '../halftone';
import { CELL, DOT } from './drift';

// Curtains hanging from the top of the page: a soft lower edge, and rays that
// thin out as they rise.
function auroraField({ cols, rows }: ArtGrid): Float32Array {
  const field = new Float32Array(cols * rows);
  const aspect = cols / rows;
  for (let row = 0; row < rows; row++) {
    const v = (row + 0.5) / rows;
    for (let col = 0; col < cols; col++) {
      const u = (col + 0.5) / cols;
      let light = 0;
      for (let curtain = 0; curtain < 2; curtain++) {
        const hem =
          0.15 + curtain * 0.13 + 0.13 * (fbm(u * aspect * 0.9, curtain * 3.7, 71) - 0.5) * 2;
        const above = hem - v;
        const rays = 0.35 + 0.9 * fbm(u * aspect * 9 + v * 0.8, curtain * 5.1, 73);
        const hung = smoothstep(-0.05, 0.03, above) * Math.exp(-Math.max(0, above) * 9);
        light += hung * rays * (0.36 - curtain * 0.14);
      }
      field[row * cols + col] = light * calm(u, v, aspect, 0.05);
    }
  }
  return field;
}

/** The sky that comes out once every tree is lit. */
export class Aurora {
  private field: Float32Array | null = null;
  private grid: ArtGrid = { cols: 0, rows: 0 };

  constructor(private readonly canvas: HTMLCanvasElement) {}

  paint(width: number, height: number, tones: [number, number, number][]): void {
    const grid = { cols: Math.ceil(width / CELL), rows: Math.ceil(height / CELL) };
    if (!this.field || grid.cols !== this.grid.cols || grid.rows !== this.grid.rows) {
      this.field = auroraField(grid);
      this.grid = grid;
    }
    const pixels = ditherField(this.field, grid, tones, CELL, CELL - DOT);
    this.canvas.width = width;
    this.canvas.height = height;
    this.canvas
      .getContext('2d')
      ?.putImageData(new ImageData(pixels, grid.cols * CELL, grid.rows * CELL), 0, 0);
    this.canvas.dataset.shown = '';
  }

  clear(): void {
    delete this.canvas.dataset.shown;
  }
}
