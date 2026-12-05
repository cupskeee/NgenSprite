import { expect, test, type Page } from '@playwright/test';
import { TOKEN } from '../playwright.config';

async function login(page: Page) {
  await page.goto(`/#token=${TOKEN}`);
  await expect(page.getByRole('heading', { name: 'Generate' })).toBeVisible();
}

test('native studio: generate, inspect, edit, save, export', async ({ page }) => {
  await login(page);
  await expect(page.getByText('Local engine')).toBeVisible();
  await page.getByLabel('Prompt').fill('red health potion');
  await page.getByLabel('Asset type').selectOption('item');
  await page.getByRole('button', { name: /^Generate/ }).click();
  await expect(page.locator('.result-block .badge.ok', { hasText: 'succeeded' })).toBeVisible({ timeout: 60_000 });
  await expect(page.locator('.result-block figure')).toHaveCount(4);
  await expect(page.locator('.result-block figure .badge', { hasText: 'valid' }).first()).toBeVisible();
  await page.screenshot({ path: 'test-results/generate.png' });

  // open the first result in the editor, draw a pixel, save as new
  await page.locator('.result-block figure').first().getByRole('button', { name: 'Edit' }).click();
  const canvas = page.getByLabel('Pixel canvas');
  await expect(canvas).toBeVisible();
  const box = (await canvas.boundingBox())!;
  await page.getByRole('button', { name: 'Pencil' }).click();
  await page.mouse.click(box.x + 6, box.y + 6);
  await page.getByRole('button', { name: 'Undo' }).click();
  await page.getByRole('button', { name: 'Redo' }).click();
  await page.getByRole('button', { name: '+ Layer' }).click();
  await page.getByRole('button', { name: 'Duplicate' }).click();
  await expect(page.getByRole('button', { name: 'Frame 2' })).toBeVisible();
  await page.getByRole('button', { name: 'Save as new' }).click();
  await expect(page.getByText(/Saved as new asset/)).toBeVisible();
  await page.screenshot({ path: 'test-results/editor.png' });

  // assets page: the edited animation (2 frames) exists; open details and export a sheet
  await page.getByRole('link', { name: 'Assets' }).click();
  await expect(page.locator('.asset-card').first()).toBeVisible();
  await page.getByLabel('Search assets').fill('potion');
  await page.locator('.asset-card').first().click();
  await expect(page.getByRole('dialog')).toBeVisible();
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Sprite sheet' }).click();
  expect((await download).suggestedFilename()).toMatch(/_sheet\.zip$/);
  await page.keyboard.press('Escape');
});

test('engines page shows measured hardware and profiles', async ({ page }) => {
  await login(page);
  await page.getByRole('link', { name: 'Engines' }).click();
  await expect(page.getByRole('heading', { name: 'Hardware' })).toBeVisible();
  // the device table appears only when PyTorch is installed (CI runs procedural-only)
  await expect(page.locator('.hw .kv').first()).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText(/PyTorch/).first()).toBeVisible();
  await expect(page.locator('.profile-card')).toHaveCount(5);
  await expect(page.getByRole('heading', { name: 'LiliPixel V1 190M' })).toBeVisible();
  await page.screenshot({ path: 'test-results/engines.png', fullPage: true });
});

test('convert page validates and converts an upload', async ({ page }) => {
  await login(page);
  await page.getByRole('link', { name: 'Convert' }).click();
  // 4x upscaled 8x8 checker sprite
  const png = await page.evaluate(async () => {
    const c = new OffscreenCanvas(64, 64);
    const ctx = c.getContext('2d')!;
    const cols = ['#ff004d', '#29adff', '#00e436', '#fff1e8'];
    for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) { ctx.fillStyle = cols[(x * 7 + y * 3) % 4]; ctx.fillRect(x * 4, y * 4, 4, 4); }
    const b = await c.convertToBlob({ type: 'image/png' });
    return Array.from(new Uint8Array(await b.arrayBuffer()));
  });
  await page.locator('input[type=file]').setInputFiles({ name: 'up.png', mimeType: 'image/png', buffer: Buffer.from(png) });
  await page.getByRole('button', { name: 'Convert', exact: true }).click();
  await expect(page.getByText('16×16 ·')).toBeVisible({ timeout: 30_000 });
});

test('unauthenticated visitor sees the connect screen', async ({ browser }) => {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Connect to this engine' })).toBeVisible();
  await page.getByLabel('Token').fill('wrong');
  await page.getByRole('button', { name: 'Connect' }).click();
  await expect(page.getByRole('alert')).toBeVisible();
  await ctx.close();
});
