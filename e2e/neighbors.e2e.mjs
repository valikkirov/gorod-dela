import { test, expect } from '@playwright/test';
test.use({ viewport:{width:390,height:844}, hasTouch:true });
for (const lang of ['ru','en']) {
  test('neighbors · inline only, menu switch persists · ' + lang, async ({page,baseURL}) => {
    await page.route('**/*', route => new URL(route.request().url()).origin === baseURL ? route.continue() : route.abort());
    await page.goto('/?season=off&lang='+lang);
    await page.locator('[data-c=skip]').tap();
    await page.evaluate(() => {
      window.sim.openCafe('cafe');
      window.city.advance(1440 * 2);
      Object.assign(window.sim.reports.at(-1), { opened:true, dayOff:false, newAware:{word:4} });
    });
    const panel = page.locator('#panel');
    await expect(panel.locator('[data-action=back], [data-action=expand]').first()).toBeAttached();
    if (await panel.locator('[data-action=back]').isVisible()) await panel.locator('[data-action=back]').tap();
    if (await panel.locator('[data-action=expand]').isVisible()) await panel.locator('[data-action=expand]').tap();
    const note = panel.locator('.neighbor-note');
    await expect(note).toContainText(lang==='ru'?'знакомых':'Word got around');
    await note.scrollIntoViewIfNeeded();
    await expect(note).toBeInViewport();
    await expect(note.locator('img')).toBeVisible();
    await expect(note.locator('button')).toHaveCount(0);
    const before = await page.evaluate(()=>window.sim.time);
    await expect.poll(()=>page.evaluate(()=>window.sim.time)).toBeGreaterThan(before);
    await page.screenshot({path:test.info().outputPath('overview.png')});
    await test.info().attach('overview',{path:test.info().outputPath('overview.png'),contentType:'image/png'});
    await page.locator('#menu-btn').tap();
    await page.locator('.menu-screen summary').tap();
    const off = page.locator('[data-menu=neighbors][data-value=off]');
    await off.tap();
    await page.locator('[data-menu=play]').tap();
    await expect(note).toHaveCount(0);
    await page.reload();
    await page.locator('#menu-btn').tap();
    await page.locator('.menu-screen summary').tap();
    await expect(off).toHaveClass(/\bon\b/);
    expect(await page.pageErrors()).toEqual([]);
  });
}
