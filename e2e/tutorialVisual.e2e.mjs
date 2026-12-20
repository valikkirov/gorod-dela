import { test, expect } from '@playwright/test';

test.use({ hasTouch: true, reducedMotion: 'reduce' });
test.beforeEach(async ({ page, baseURL }) => {
  await page.route('**/*', route =>
    new URL(route.request().url()).origin === baseURL ? route.continue() : route.abort());
  await page.goto('/?season=off&lang=ru');
  await expect(page.locator('[data-c=resident]')).toBeVisible();
});
test.afterEach(async ({ page }) => expect(await page.pageErrors()).toEqual([]));

test('small phone · route and controls stay accessible', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  const bubble = page.locator('.coach-bubble');
  await page.locator('[data-c=resident]').tap();
  await expect(bubble).toHaveAttribute('data-step', 'card');
  await expect(page.locator('.lesson-route')).toBeInViewport();
  await expect(page.locator('.lesson-route')).toContainText(/→\s*\d\d:\d\d/);
  await expect.poll(() => page.evaluate(() =>
    document.querySelector('#drawer').getBoundingClientRect().top -
    document.querySelector('.coach-bubble').getBoundingClientRect().bottom)).toBeGreaterThanOrEqual(0);
  await page.locator('[data-c=drink]').tap();
  await page.locator('[data-step=guess] [data-c=drink]').tap();
  await page.locator('[data-action=open-cafe][data-item=kiosk]').tap();
  await page.locator('[data-c=buy]').tap();
  await expect(bubble).toHaveAttribute('data-step','venue');
  await expect(page.locator('.lesson-opening')).toBeHidden();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator('.lesson-opening')).toBeVisible();
  expect(await page.locator('.lesson-opening').evaluate(el => el.getAnimations({subtree:true}).length)).toBe(0);
  await page.locator('[data-c=ok]').tap();
  await expect(bubble).toHaveAttribute('data-step','price');
});

test('walking resident · use the live path and clear it on exit', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => {
    for (let i = 0; i < 150 && !window.sim.residents.some(r => r.walking); i++) window.city.advance(1);
  });
  await page.locator('[data-c=resident]').tap();
  await expect(page.locator('.coach-bubble')).toHaveAttribute('data-step','card');
  await expect.poll(() => page.evaluate(() => {
    const id = window.scene.hooks.lessonWalker();
    const walker = window.sim.residents[id];
    return walker?.walking && walker.visible && walker.path.length > 0;
  })).toBe(true);
  await expect(page.locator('#panel .status')).toBeVisible();
  await page.locator('[data-c=skip]').tap();
  expect(await page.evaluate(() => window.scene.hooks.lessonWalker())).toBeUndefined();
});
