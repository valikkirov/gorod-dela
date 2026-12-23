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
