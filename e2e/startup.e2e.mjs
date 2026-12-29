import { test, expect } from '@playwright/test';

test('first menu tap during slow Web startup opens it once', async ({ page, baseURL }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== baseURL) return route.abort();
    if (/assets\/main-.*\.js$/.test(url.pathname)) await new Promise(resolve => setTimeout(resolve, 2500));
    await route.continue();
  });
  await page.goto('/?seed=42&season=off&lang=ru');
  await page.locator('#menu-btn').click();
  await expect(page.locator('.main-menu')).toHaveCount(1, { timeout: 15000 });
});

test.describe('mobile startup', () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });

  test('menu touch target survives language and HUD initialization', async ({ page, baseURL }) => {
    let resume;
    const gate = new Promise(resolve => { resume = resolve; });
    await page.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.origin !== baseURL) return route.abort();
      if (/assets\/main-.*\.js$/.test(url.pathname)) await gate;
      await route.continue();
    });
    await page.goto('/?seed=42&season=off&lang=ru', { waitUntil: 'commit' });
    const menu = page.locator('#menu-btn');
    await expect(menu).toBeVisible();
    await page.waitForFunction(() => [...document.styleSheets].some(sheet => sheet.href?.includes('/assets/main-')));
    const box = await menu.boundingBox();
    resume();
    await expect(page.locator('#mobile-actions #map-tools')).toBeVisible();
    expect(await menu.evaluate((el, { x, y, width, height }) =>
      el.contains(document.elementFromPoint(x + width / 2, y + height / 2)), box)).toBe(true);
    await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
    await expect(page.locator('.main-menu')).toHaveCount(1);
  });
});
