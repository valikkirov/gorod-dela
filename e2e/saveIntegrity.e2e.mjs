import { test, expect } from '@playwright/test';

test('corrupt primary save survives real timer, visibility and pagehide in a fresh browser profile', async ({context,page,baseURL}) => {
  await context.route('**/*', route => new URL(route.request().url()).origin === baseURL ? route.continue() : route.abort());
  const raw = '{"city":1,"main":';
  await context.addInitScript(raw => localStorage.setItem('gorod-dela:save', raw), raw);
  await page.goto('/?season=off&lang=ru');
  await expect(page.locator('[data-save-recovery]')).toBeVisible();
  await expect(page.locator('[data-save-recovery]')).toContainText('Сохранение защищено');
  await page.waitForTimeout(5800);
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', {configurable:true,value:'hidden'});
    document.dispatchEvent(new Event('visibilitychange'));
    window.dispatchEvent(new Event('pagehide'));
  });
  expect(await page.evaluate(() => localStorage.getItem('gorod-dela:save'))).toBe(raw);
  await page.locator('[data-save-recovery] button').first().click();
  await expect(page.locator('[data-save-recovery]')).toBeVisible();
  expect(await page.pageErrors()).toEqual([]);
});
