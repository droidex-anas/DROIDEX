export type PieceKind = 'snow' | 'spark' | 'ember';

/** A loose bit of snow or a spark in the air. */
export interface Piece {
  kind: PieceKind;
  x: number;
  y: number;
  vx: number;
  vy: number;
  age: number;
  life: number;
  gravity: number;
  /** The share of its speed it loses in a second. */
  drag: number;
}

export interface Pieces {
  /** A fixed pool: only the first `count` are in the air. */
  pool: Piece[];
  count: number;
}

const MOST_PIECES = 640;

export function createPieces(): Pieces {
  const pool = Array.from(
    { length: MOST_PIECES },
    (): Piece => ({
      kind: 'snow',
      x: 0,
      y: 0,
      vx: 0,
      vy: 0,
      age: 0,
      life: 0,
      gravity: 0,
      drag: 0,
    }),
  );
  return { pool, count: 0 };
}

export function addPiece(
  pieces: Pieces,
  kind: PieceKind,
  x: number,
  y: number,
  vx: number,
  vy: number,
  life: number,
): void {
  if (pieces.count === MOST_PIECES) return;
  const piece = pieces.pool[pieces.count++];
  piece.kind = kind;
  piece.x = x;
  piece.y = y;
  piece.vx = vx;
  piece.vy = vy;
  piece.age = 0;
  piece.life = life;
  piece.gravity = kind === 'snow' ? 620 : 70;
  piece.drag = kind === 'snow' ? 1.2 : 2.4;
}

/** Moves every piece, dropping those that fade out or reach the ground. */
export function stepPieces(pieces: Pieces, seconds: number, groundAt: (x: number) => number): void {
  const { pool } = pieces;
  let index = 0;
  while (index < pieces.count) {
    const piece = pool[index];
    const kept = Math.exp(-piece.drag * seconds);
    piece.age += seconds;
    piece.vx *= kept;
    piece.vy = piece.vy * kept + piece.gravity * seconds;
    piece.x += piece.vx * seconds;
    piece.y += piece.vy * seconds;
    if (piece.age < piece.life && (piece.vy < 0 || piece.y < groundAt(piece.x))) {
      index++;
      continue;
    }
    pieces.count--;
    pool[index] = pool[pieces.count];
    pool[pieces.count] = piece;
  }
}
