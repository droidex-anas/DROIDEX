import { expect, test } from '@playwright/test';
import { openFiles, showFiles } from './filesFixture';

function pdfFixture(width = 1000): number[] {
  const stream = (width: number, height: number) =>
    `1 1 1 rg 0 0 ${width} ${height} re f\n` +
    `1 0 0 rg 0 0 60 ${height} re f\n` +
    `0 0 1 rg ${width - 60} 0 60 ${height} re f\n` +
    `0 0 0 rg BT /F1 18 Tf 5 160 Td (LEFT) Tj ET\n` +
    `BT /F1 18 Tf ${width - 58} 160 Td (RIGHT) Tj ET\n`;
  const wide = stream(width, 360);
  const portrait = stream(180, 360);
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>',
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${width} 360] /Resources << /Font << /F1 7 0 R >> >> /Contents 5 0 R >>`,
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 180 360] /Resources << /Font << /F1 7 0 R >> >> /Contents 6 0 R >>',
    `<< /Length ${wide.length} >>\nstream\n${wide}endstream`,
    `<< /Length ${portrait.length} >>\nstream\n${portrait}endstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  for (const [index, object] of objects.entries()) {
    offsets.push(pdf.length);
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
  }
  const xref = pdf.length;
  pdf += `xref\n0 ${offsets.length}\n0000000000 65535 f \n`;
  pdf += offsets
    .slice(1)
    .map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`)
    .join('');
  pdf += `trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return Array.from(new TextEncoder().encode(pdf));
}

test('Refresh renders updated PDF bytes on the same path', async ({ page }) => {
  await openFiles(page, { '/repo': { '': { 'edges.pdf': 'file' } } });
  const disk = await page.evaluateHandle((data) => {
    const disk = { data, reads: 0, ctimeMs: 1 };
    Object.assign(window.droidex, {
      filesPreview: async () => {
        disk.reads += 1;
        return {
          category: 'pdf',
          encoding: 'binary',
          ctimeMs: disk.ctimeMs,
          previewable: true,
          data: disk.data.slice(),
          totalSize: disk.data.length,
          sizeCapBytes: 10_000_000,
        };
      },
    });
    return disk;
  }, pdfFixture(600));
  const tree = await showFiles(page, 'repo-chat');
  await tree.getByRole('treeitem', { name: 'edges.pdf' }).click();
  const pane = page.getByRole('complementary', { name: 'Utility pane' });
  const firstPage = pane.getByRole('img', { name: 'Page 1', exact: true });
  const next = pane.getByRole('button', { name: 'Next page', exact: true });
  const drawnShape = () =>
    firstPage
      .locator('canvas')
      .evaluate((canvas: HTMLCanvasElement) => (canvas.width / canvas.height).toFixed(1));
  await expect.poll(drawnShape).toBe((600 / 360).toFixed(1));
  await next.click();
  await expect(next).toBeDisabled();
  const reads = await disk.evaluate((disk) => disk.reads);
  await page.getByRole('button', { name: 'Refresh files' }).click();
  await expect.poll(() => disk.evaluate((disk) => disk.reads)).toBe(reads + 1);
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
  await expect(next).toBeDisabled();
  const replacement = pdfFixture(800);
  await disk.evaluate((disk, data) => {
    disk.data = data;
    disk.ctimeMs += 1;
  }, replacement);
  await page.getByRole('button', { name: 'Refresh files' }).click();
  await expect.poll(drawnShape).toBe((800 / 360).toFixed(1));
  await expect(next).toBeEnabled();
  await expect(page.getByText("Couldn't open this PDF", { exact: true })).toHaveCount(0);
});

test('PDF edges remain reachable and fitting pages stay centered', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-06-01T12:00:00Z'));
  await openFiles(page, { '/repo': { '': { 'edges.pdf': 'file' } } });
  await page.evaluate((data) => {
    Object.assign(window.droidex, {
      filesPreview: async () => ({
        category: 'pdf',
        previewable: true,
        data,
        totalSize: data.length,
        sizeCapBytes: 10_000_000,
        path: { root: '/repo', relative: 'edges.pdf' },
      }),
    });
  }, pdfFixture());
  const tree = await showFiles(page, 'repo-chat');
  await tree.getByRole('treeitem', { name: 'edges.pdf' }).click();
  const pane = page.getByRole('complementary', { name: 'Utility pane' });
  const firstPage = pane.getByRole('img', { name: 'Page 1', exact: true });
  await expect(firstPage.locator('canvas')).toBeVisible();
  const measure = () =>
    firstPage.evaluate((element) => {
      const scroller = element.closest('[role="document"]')!;
      const sheet = element.getBoundingClientRect();
      const left = scroller.getBoundingClientRect().left;
      return {
        width: sheet.width,
        height: sheet.height,
        paneWidth: scroller.clientWidth,
        left: sheet.left - left,
        right: left + scroller.clientWidth - sheet.right,
      };
    });
  const fitting = await measure();
  expect(fitting.width).toBeLessThan(fitting.paneWidth);
  expect(Math.abs(fitting.left - fitting.right)).toBeLessThanOrEqual(1);
  expect(Math.abs(fitting.height - (fitting.width * 360) / 1000)).toBeLessThanOrEqual(2);

  for (let step = 0; step < 4; step += 1)
    await pane.getByRole('button', { name: 'Zoom in', exact: true }).click();
  await expect.poll(async () => (await measure()).width).toBeGreaterThan(fitting.paneWidth);
  const scrollTo = (edge: 'left' | 'right') =>
    firstPage.evaluate((element, edge) => {
      const scroller = element.closest('[role="document"]')!;
      scroller.scrollLeft = edge === 'left' ? 0 : scroller.scrollWidth;
    }, edge);
  await scrollTo('left');
  expect((await measure()).left).toBeGreaterThanOrEqual(-1);
  await scrollTo('right');
  expect((await measure()).right).toBeGreaterThanOrEqual(-1);
});
