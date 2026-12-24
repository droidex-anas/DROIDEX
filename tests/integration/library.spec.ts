import { expect, test } from '@playwright/test';
import { openProject, savedDoc } from './projectsFixture';

test('the Library fills its width with cards each time it opens', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openProject(page, {
    artifacts: ['One', 'Two', 'Three', 'Four', 'Five'].map((title) => savedDoc(title, title)),
  });
  const library = page.getByRole('button', { name: 'Library', exact: true });
  const cards = page.getByRole('region', { name: 'Artifacts gallery' }).locator('.grid');
  await library.click();
  await page
    .getByRole('radiogroup', { name: 'Layout' })
    .getByRole('radio', { name: 'Grid' })
    .click();
  await expect(cards).toBeVisible();
  // Opened again, its list is there from the first frame.
  await page.getByTestId('sidebar-project').click();
  await library.click();
  await expect(cards).toHaveCSS('grid-template-columns', /^(\S+ ){4}\S+$/);
});
