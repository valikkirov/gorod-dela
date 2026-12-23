import { test, expect } from '@playwright/test';

test.beforeEach(async ({ context, baseURL, page }) => {
  await context.route('**/*', (route) =>
    new URL(route.request().url()).origin === baseURL ? route.continue() : route.abort(),
  );
  page.on('pageerror', (error) => console.error(error.message));
});
test.afterEach(async ({ page }) => {
  expect((await page.pageErrors()).map((e) => e.message)).toEqual([]);
});

function controls(page) {
  const bubble = page.locator('.coach-bubble');
  const step = async (id) => {
    await expect(bubble).toHaveAttribute('data-step', id);
    await expect(bubble).toBeInViewport({ ratio: 0.99 });
    if (['card', 'open', 'venue', 'price', 'first', 'stock', 'report', 'detail'].includes(id)) {
      await test.info().attach(id, { body: await page.screenshot(), contentType: 'image/png' });
    }
  };
  const click = async (loc) => {
    if (await page.evaluate(() => navigator.maxTouchPoints > 0)) await loc.tap();
    else await loc.click();
  };
  const coach = (id) => click(bubble.locator('[data-c="' + id + '"]'));
  const action = (id, item) =>
    click(page.locator('#panel [data-action="' + id + '"][data-item="' + item + '"]').first());
  return { bubble, step, click, coach, action };
}

async function start(page, lang) {
  await page.goto('/?season=off&lang=' + lang);
  const { step, coach } = controls(page);
  await step('resident');
  await expect(page.locator('[data-c=resident]')).toHaveText(
    lang === 'ru' ? 'Показать жителя' : 'Show a resident',
  );
  await coach('resident');
  await step('card');
}

for (const [venue, lang, width, height, resumeStock] of [
  ['cafe', 'ru', 390, 844],
  ['kiosk', 'en', 1440, 900],
  ['cafe', 'ru', 390, 844, 'target'],
  ['cafe', 'ru', 390, 844, 'batch'],
]) {
  test.describe(venue, () => {
    test.use({ viewport: { width, height }, hasTouch: width < 600 });
    test(
      resumeStock ? '@resume stock confirmation after reload · ' + resumeStock : 'from resident to day report · ' + lang,
      async ({ page }) => {
        const { bubble, step, coach, action } = controls(page);
        const cafe = venue === 'cafe';
        await start(page, lang);
        await coach(cafe ? 'drink' : 'snack');
        await step('guess');
        await coach(cafe ? 'drink' : 'snack');
        await step('open');
        await action('open-cafe', venue);
        expect(await page.evaluate(() => window.sim.cash)).toBe(350000);
        await coach('back');
        expect(await page.evaluate(() => window.sim.cafe.opened)).toBe(false);
        await action('open-cafe', venue);
        await coach('buy');
        await expect(bubble.locator('.lesson-opening img')).toHaveJSProperty('complete', true);
        await expect(bubble.locator('.lesson-opening img')).toHaveAttribute('src', /card-(kiosk|cafe)/);
        await page.waitForFunction(() => document.querySelector('.lesson-opening img')?.naturalWidth > 0);
        await page.evaluate(() => Promise.all(document.querySelector('.lesson-opening').getAnimations({subtree:true}).map(a => a.finished)));
        await step('venue');
        expect(await page.evaluate(() => window.sim.cash)).toBe(cafe ? 270000 : 310000);
        await coach('ok');
        await step('price');
        await expect(page.locator('#panel .price-row').first()).toBeInViewport();
        await action(cafe ? 'price-down' : 'price-up', 'americano');
        const price = cafe ? 140 : 160;
        await expect(bubble).toContainText(cafe ? '140' : '$3.20');
        expect(await page.evaluate(() => window.sim.cafe.menu.find((i) => i.id === 'americano').price)).toBe(
          price,
        );
        await coach('keep');
        await step('reaction');
        await expect(bubble.locator('.coach-speaker b').first()).toContainText(/Лёша|Leo Miller/i);
        await coach('ok');
        await step('speed');
        await coach(cafe ? 'fast' : 'normal');
        await step('guest');
        // Advance only the simulation clock between decisions. Let Phaser deliver sale events.
        await page.evaluate(async () => {
          for (let i = 0; i < 36 && document.querySelector('[data-step="guest"]'); i++) {
            window.city.advance(5);
            await new Promise((resolve) => requestAnimationFrame(resolve));
          }
        });
        await step('first');
        await coach('ok');
        await step('stock');
        if (resumeStock === 'batch') {
          await coach('target');
          await coach('batch');
          await action('order', 'beans');
          expect(await page.evaluate(() => window.sim.cafe.stock.pending.beans)).toBe(20);
        } else if (resumeStock) {
          await coach('target');
          const initial = await page.evaluate(() => window.sim.cafe.stock.keep.beans);
          await action('keep-down', 'beans');
          expect(await page.evaluate(() => window.sim.cafe.stock.keep.beans)).toBeLessThan(initial);
        } else await coach('leave');
        if (resumeStock) {
          await step('stockResult');
          const receipt = await bubble.locator('p').innerText();
          expect(receipt).toContain('Кофейное зерно');
          const snapshot = () => page.evaluate(() => {
            const stock = window.sim.cafe.stock;
            return [stock.keep.beans, stock.pending.beans ?? 0, window.sim.cash];
          });
          const before = await snapshot();
          await page.reload();
          await expect(bubble).toBeVisible();
          expect(await snapshot()).toEqual(before);
          await step('stockResult');
          await expect(bubble.locator('p')).toHaveText(receipt);
          await expect(page.locator('#panel [data-action="keep-up"][data-item="beans"]').first()).toBeVisible();
          await coach('ok');
          await step('wait');
          return;
        }
        await step('wait');
        await page.evaluate(() => window.city.advance(1440 - window.sim.minute));
        await step('report');
        await coach('ok');
        await step('reportMemory');
        await expect(bubble.locator('.coach-speaker b').first()).toContainText(/Зинаида|Evelyn Finch/i);
        await expect(bubble.locator('[data-c=finish]')).toBeInViewport({ratio:0.99});
        const story = await page.evaluate(() => window.sim.cafe.openingStory);
        expect(story.first.price).toBeGreaterThan(0);
        const r = await page.evaluate(() => window.sim.reports.at(-1));
        expect(r.day).toBe(1);
        expect(r.guests).toBeGreaterThan(0);
        expect(r.profit).toBe(
          r.revenue - r.food - r.wages - r.rent - r.utilities - r.tax - r.marketing - (r.other ?? 0),
        );
        expect(story.result.profit).toBe(r.profit);
        if (cafe) {
          await coach('action');
          await expect(page.locator('#panel .aware')).toBeVisible();
        } else await coach('finish');
        await expect(bubble).toHaveCount(0);
      },
    );
  });
}

test.describe('mobile', () => {
  test.use({ viewport: { width: 360, height: 740 }, hasTouch: true });
  test('skip, reload and replay from the main menu', async ({ page }) => {
    const { bubble, step, coach, click } = controls(page);
    await start(page, 'ru');
    await coach('skip');
    await expect(bubble).toHaveCount(0);
    await page.reload();
    await page.waitForFunction(() => !!window.sim);
    await expect(bubble).toHaveCount(0);
    await click(page.locator('#menu-btn'));
    await click(page.locator('[data-menu=tutorial]'));
    await step('resident');
  });
  test('@resume a resident card after reload', async ({ page }) => {
    const { step } = controls(page);
    await start(page, 'ru');
    const title = page.locator('#panel .card-head b').first();
    const name = await title.innerText();
    expect(name.trim()).not.toBe('');
    await page.reload();
    await step('card');
    await expect(title).toHaveText(name);
    await expect(title).toBeInViewport();
    await controls(page).coach('drink');
    await step('guess');
  });
});

test.describe('one screen at midnight', () => {
  test.use({ viewport: { width: 360, height: 740 }, hasTouch: true });
  test('late opening · no sale · no invented guest · finish once', async ({page}) => {
    const {step, coach, action, bubble} = controls(page);
    await page.goto('/?season=off&lang=ru');
    await step('resident');
    await coach('direct');
    await step('open');
    await page.evaluate(() => window.city.advance(1430 - window.sim.minute));
    await action('open-cafe', 'kiosk');
    await coach('buy');
    await step('venue');
    await coach('ok');
    await step('price');
    await coach('keep');
    await step('reaction');
    await coach('ok');
    await step('speed');
    await coach('fast');
    await page.evaluate(() => window.city.advance(12));
    await step('report');
    await expect(bubble).toContainText('Первый шаг');
    expect(await page.evaluate(() => window.sim.cafe.openingStory.first)).toBeUndefined();
    await expect(bubble.locator('[data-c=finish]')).toBeInViewport({ratio:0.99});
    await coach('finish');
    await page.reload();
    await page.waitForFunction(() => !!window.sim);
    await expect(bubble).toHaveCount(0);
  });
});
