import { test, expect } from '@playwright/test';

test.use({ hasTouch: true });
for (const [lang, width, height, ui] of [['ru', 320, 640, 1.3], ['en', 390, 844, 1], ['ru', 430, 932, 1]]) {
  test(`Mobile header · ${lang} · ${width} · ${ui}`, async ({ page, baseURL }) => {
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.route('**/*', route => new URL(route.request().url()).origin === baseURL
      ? route.continue() : route.abort());
    await page.addInitScript(scale => localStorage.setItem('gorod-dela:settings', JSON.stringify({ ui: scale })), ui);
    const portrait = { width, height };
    await page.setViewportSize(portrait);
    await page.goto('/?seed=42&season=ny&lang=' + lang);
    const button = page.locator('#map-tools');
    const tools = page.locator('#zoom');
    const bar = page.locator('#topbar');
    await expect(button).toHaveAccessibleName(lang === 'ru' ? 'Карта и звук' : 'Map and sound');
    await page.locator('[data-role=pause]').tap();
    await page.locator('[data-role=cycle]').tap();
    await page.evaluate(() => document.fonts.ready);
    await expect(tools).toBeHidden();
    expect((await bar.boundingBox()).height).toBeLessThan(120);
    const check = async () => {
      expect(await bar.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
      const boxes = await bar.locator('button:visible').evaluateAll(items =>
        items.map(item => item.getBoundingClientRect().toJSON()));
      expect(boxes.length).toBeGreaterThanOrEqual(5);
      for (const box of boxes) {
        expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44);
        expect(box.x + box.width).toBeLessThanOrEqual(width);
      }
    };
    await check();
    await button.tap();
    await expect(button).toHaveAttribute('aria-expanded', 'true');
    await check();
    for (const z of ['in', 'out', 'fit']) await tools.locator('[data-zoom=' + z + ']').tap();
    await tools.locator('#sound').tap();
    await expect(page.locator('#sound-panel')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('#sound-panel')).toBeHidden();
    await expect(button).toBeFocused();
    await button.tap();
    await page.setViewportSize({ width: 1024, height: 600 });
    await expect(page.locator('#game #zoom')).toBeVisible();
    await expect(page.locator('#menu-top')).toBeVisible();
    await expect(page.locator('#topbar > #speeds')).toBeVisible();
    await page.setViewportSize(portrait);
    await expect(button).toHaveAttribute('aria-expanded', 'false');
    await button.tap();
    await page.locator('#menu-btn').tap();
    await expect(tools).toBeHidden();
    await expect(page.locator('.menu-overlay')).toBeVisible();
    expect(errors).toEqual([]);
  });
}
