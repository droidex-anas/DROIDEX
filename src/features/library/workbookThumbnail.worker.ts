import { readSheet } from 'read-excel-file/web-worker';

self.onmessage = ({ data }: MessageEvent<ArrayBuffer>) => {
  void readSheet(new Blob([data]))
    .then((rows) => {
      self.postMessage(
        rows.slice(0, 7).map((row) =>
          row.slice(0, 4).map((cell) => {
            if (cell === null) return '';
            if (cell instanceof Date) return cell.toISOString().slice(0, 10);
            return String(cell);
          }),
        ),
      );
    })
    .catch(() => {
      self.postMessage(null);
    });
};
