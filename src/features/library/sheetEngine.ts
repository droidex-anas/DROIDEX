// Pure spreadsheet model + CSV serialization + lightweight formula evaluator
// for Library interactive sheets (`table` artifacts).

export const DEFAULT_SHEET_ROWS = 28;
export const DEFAULT_SHEET_COLS = 10;

export type CellAlign = 'left' | 'center' | 'right';

export interface CellFormat {
  bold?: boolean;
  italic?: boolean;
  align?: CellAlign;
}

export interface SheetData {
  rows: string[][];
}

export function columnIndexToLetter(index: number): string {
  let n = index;
  let result = '';
  while (n >= 0) {
    result = String.fromCharCode((n % 26) + 65) + result;
    n = Math.floor(n / 26) - 1;
  }
  return result;
}

export function cellAddress(row: number, col: number): string {
  return `${columnIndexToLetter(col)}${String(row + 1)}`;
}

export function parseCellAddress(ref: string): { row: number; col: number } | null {
  const match = /^([A-Za-z]+)(\d+)$/.exec(ref.trim());
  if (!match) return null;
  const letters = match[1].toUpperCase();
  const rowNum = Number.parseInt(match[2], 10);
  if (!Number.isFinite(rowNum) || rowNum < 1) return null;
  let col = 0;
  for (let i = 0; i < letters.length; i++) {
    col = col * 26 + (letters.charCodeAt(i) - 64);
  }
  return { row: rowNum - 1, col: col - 1 };
}

/** Parse RFC-4180 CSV or TSV into a normalized 2D grid with minimum workspace size. */
export function parseCsvToGrid(
  raw: string,
  minRows = DEFAULT_SHEET_ROWS,
  minCols = DEFAULT_SHEET_COLS,
): string[][] {
  const parsed: string[][] = [];
  if (raw.trim().length > 0) {
    const firstLine = raw.split(/\r?\n/, 1)[0] ?? '';
    const delimiter = firstLine.includes('\t') && !firstLine.includes(',') ? '\t' : ',';
    let row: string[] = [];
    let field = '';
    let inQuotes = false;

    for (let i = 0; i < raw.length; i++) {
      const ch = raw[i];
      if (inQuotes) {
        if (ch === '"') {
          if (raw[i + 1] === '"') {
            field += '"';
            i++;
          } else {
            inQuotes = false;
          }
        } else {
          field += ch;
        }
      } else if (ch === '"') {
        inQuotes = true;
      } else if (ch === delimiter) {
        row.push(field);
        field = '';
      } else if (ch === '\r') {
        if (raw[i + 1] === '\n') i++;
        row.push(field);
        parsed.push(row);
        row = [];
        field = '';
      } else if (ch === '\n') {
        row.push(field);
        parsed.push(row);
        row = [];
        field = '';
      } else {
        field += ch;
      }
    }
    if (field.length > 0 || row.length > 0) {
      row.push(field);
      parsed.push(row);
    }
  }

  const colCount = Math.max(
    minCols,
    parsed.reduce((max, r) => Math.max(max, r.length), 0),
  );
  const rowCount = Math.max(minRows, parsed.length + 4);
  const grid: string[][] = [];
  for (let r = 0; r < rowCount; r++) {
    const src = parsed[r] ?? [];
    const next = new Array<string>(colCount);
    for (let c = 0; c < colCount; c++) {
      next[c] = src[c] ?? '';
    }
    grid.push(next);
  }
  return grid;
}

/** Serialize only the non-empty bounding box of a 2D grid to clean RFC-4180 CSV. */
export function serializeGridToCsv(grid: readonly (readonly string[])[]): string {
  let maxRow = -1;
  let maxCol = -1;
  for (let r = 0; r < grid.length; r++) {
    const row = grid[r];
    for (let c = 0; c < row.length; c++) {
      if (row[c].trim() !== '') {
        if (r > maxRow) maxRow = r;
        if (c > maxCol) maxCol = c;
      }
    }
  }
  if (maxRow < 0 || maxCol < 0) return '';

  const lines: string[] = [];
  for (let r = 0; r <= maxRow; r++) {
    const cells: string[] = [];
    for (let c = 0; c <= maxCol; c++) {
      const value = grid[r]?.[c] ?? '';
      if (/[",\r\n]/.test(value)) {
        cells.push(`"${value.replaceAll('"', '""')}"`);
      } else {
        cells.push(value);
      }
    }
    lines.push(cells.join(','));
  }
  return lines.join('\n');
}

function collectRangeNumbers(
  grid: readonly (readonly string[])[],
  expr: string,
  visited: Set<string>,
): number[] {
  const values: number[] = [];
  for (const part of expr.split(',')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    if (trimmed.includes(':')) {
      const parts = trimmed.split(':');
      const start = parseCellAddress(parts[0] || '');
      const end = parseCellAddress(parts[1] || '');
      if (!start || !end) continue;
      const r0 = Math.min(start.row, end.row);
      const r1 = Math.max(start.row, end.row);
      const c0 = Math.min(start.col, end.col);
      const c1 = Math.max(start.col, end.col);
      for (let r = r0; r <= r1; r++) {
        for (let c = c0; c <= c1; c++) {
          const val = evaluateCellNumeric(grid, r, c, visited);
          if (val !== null) values.push(val);
        }
      }
    } else {
      const addr = parseCellAddress(trimmed);
      if (addr) {
        const val = evaluateCellNumeric(grid, addr.row, addr.col, visited);
        if (val !== null) values.push(val);
      } else {
        const num = Number(trimmed);
        if (Number.isFinite(num)) values.push(num);
      }
    }
  }
  return values;
}

function evaluateCellNumeric(
  grid: readonly (readonly string[])[],
  row: number,
  col: number,
  visited: Set<string>,
): number | null {
  const raw = grid[row]?.[col]?.trim() ?? '';
  if (!raw) return null;
  const rendered = evaluateCellDisplay(grid, row, col, visited);
  const cleaned = rendered.replace(/[$,%\s]/g, '');
  if (!cleaned) return null;
  const num = Number(cleaned);
  return Number.isFinite(num) ? num : null;
}

function evaluateArithmetic(expr: string): number | null {
  // Strictly allow numbers, whitespace, parentheses, and + - * / operators.
  const sanitized = expr.trim();
  if (!sanitized || !/^[\d.+\-*/()\s]+$/.test(sanitized)) return null;
  const tokens = sanitized.match(/\d*\.?\d+|[+\-*/()]/g);
  if (!tokens) return null;
  let pos = 0;

  const parseExpr = (): number => {
    let left = parseTerm();
    while (tokens[pos] === '+' || tokens[pos] === '-') {
      const op = tokens[pos++];
      const right = parseTerm();
      left = op === '+' ? left + right : left - right;
    }
    return left;
  };

  const parseTerm = (): number => {
    let left = parseFactor();
    while (tokens[pos] === '*' || tokens[pos] === '/') {
      const op = tokens[pos++];
      const right = parseFactor();
      left = op === '*' ? left * right : right === 0 ? Number.NaN : left / right;
    }
    return left;
  };

  const parseFactor = (): number => {
    if (tokens[pos] === '-') {
      pos++;
      return -parseFactor();
    }
    if (tokens[pos] === '+') {
      pos++;
      return parseFactor();
    }
    if (tokens[pos] === '(') {
      pos++;
      const value = parseExpr();
      if (tokens[pos] === ')') pos++;
      return value;
    }
    const token = tokens[pos++];
    return token ? Number(token) : Number.NaN;
  };

  const value = parseExpr();
  return pos === tokens.length && Number.isFinite(value) ? value : null;
}

function formatNumberResult(n: number): string {
  if (!Number.isFinite(n)) return '#ERR';
  if (Number.isInteger(n)) return String(n);
  return Number(n.toFixed(4)).toString();
}

/** Evaluate a cell's displayed string, supporting basic spreadsheet formulas (`=SUM`, `=AVG`, `=COUNT`, `=MIN`, `=MAX`, arithmetic). */
export function evaluateCellDisplay(
  grid: readonly (readonly string[])[],
  row: number,
  col: number,
  visited = new Set<string>(),
): string {
  const raw = grid[row]?.[col] ?? '';
  if (!raw.startsWith('=')) return raw;

  const key = `${String(row)}:${String(col)}`;
  if (visited.has(key)) return '#CYCLE';
  const nextVisited = new Set(visited);
  nextVisited.add(key);

  const formula = raw.slice(1).trim();
  if (!formula) return '';

  const fnMatch = /^([A-Za-z]+)\(([^()]*)\)$/.exec(formula);
  if (fnMatch) {
    const fn = fnMatch[1].toUpperCase();
    const nums = collectRangeNumbers(grid, fnMatch[2], nextVisited);
    if (fn === 'SUM') return formatNumberResult(nums.reduce((a, b) => a + b, 0));
    if (fn === 'AVG' || fn === 'AVERAGE') {
      return nums.length === 0
        ? '0'
        : formatNumberResult(nums.reduce((a, b) => a + b, 0) / nums.length);
    }
    if (fn === 'COUNT') return String(nums.length);
    if (fn === 'MIN') return nums.length === 0 ? '0' : formatNumberResult(Math.min(...nums));
    if (fn === 'MAX') return nums.length === 0 ? '0' : formatNumberResult(Math.max(...nums));
  }

  // Substitute cell references inside simple arithmetic expressions, propagating cycles.
  const substituted = formula.replace(/\b([A-Za-z]+\d+)\b/g, (ref) => {
    const addr = parseCellAddress(ref);
    if (!addr) return ref;
    const rendered = evaluateCellDisplay(grid, addr.row, addr.col, nextVisited);
    if (rendered === '#CYCLE') return '#CYCLE';
    const cleaned = rendered.replace(/[$,%\s]/g, '');
    const num = cleaned ? Number(cleaned) : 0;
    return Number.isFinite(num) ? String(num) : '0';
  });
  if (substituted.includes('#CYCLE')) return '#CYCLE';
  const numeric = evaluateArithmetic(substituted);
  if (numeric !== null) return formatNumberResult(numeric);

  return raw;
}
