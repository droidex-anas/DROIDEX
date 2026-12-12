import { SpreadsheetGrid } from '../documents/SpreadsheetGrid';

export const TABLE_ROW_LIMIT = 500;
export const TABLE_COL_LIMIT = 50;

export function PreviewTable({ rows }: { rows: string[][] }) {
  return <SpreadsheetGrid grid={rows} readOnly />;
}
