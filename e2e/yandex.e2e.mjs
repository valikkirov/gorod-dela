import { test, expect } from '@playwright/test';
import lz from 'lz-string';
const { decompressFromBase64 } = lz;
const origin = 'http://127.0.0.1:4190';
async function device(context, state, locale = 'ru') {
  await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await context.exposeFunction('mockYaRead', () => ({ ...state }));
  await context.exposeFunction('mockYaWrite', (data, flush) => {
    if (flush !== true) throw new Error('Unconfirmed write');
    Object.assign(state, data);
  });
  await context.addInitScript(lang => {
    window.YaGames = { init: async () => ({
      environment: { i18n: { lang } },
      features: { LoadingAPI: { ready() {} }, GameplayAPI: { start() {}, stop() {} } },
      on() {},
      getPlayer: async () => ({
        getData: () => window.mockYaRead(),
        setData: (data, flush) => window.mockYaWrite(data, flush),
      }),
    }) };
  }, locale);
  const page = await context.newPage();
  await page.goto(origin + '/?season=off&lang=ru');
  await expect(page.locator('[data-menu=play]')).toBeVisible();
  return page;
}
const syncButton = page => page.locator('.main-menu .vk-sync button').first();
const snapshot = page => page.evaluate(() => [window.sim.time, window.sim.cash, window.sim.cafe.item('americano').price]);
const cloudGame = state => state.save ? JSON.parse(decompressFromBase64(state.save)).main : null;
async function save(page) {
  await expect(syncButton(page)).toBeEnabled();
  await syncButton(page).click();
  await expect(page.locator('.main-menu .vk-sync')).toContainText('Копия подтверждена SDK');
}
test('synthetic phone and desktop: price, time and confirmed cloud transfer', async ({ browser }) => {
  const cloud = {};
  const mobile = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true });
  const desktop = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  try {
    const phone = await device(mobile, cloud);
    await phone.evaluate(() => {
      if (!window.sim.openCafe('kiosk')) throw Error('Unable to open synthetic kiosk');
      window.sim.setPrice('americano', 150);
      window.city.advance(5);
    });
    const expected = await snapshot(phone);
    await save(phone);
    expect(cloudGame(cloud).time).toBe(expected[0]);
    const pc = await device(desktop, cloud);
    expect(await snapshot(pc)).toEqual(expected);
    await pc.evaluate(() => window.sim.setPrice('americano', 140));
    await save(pc);
    await phone.evaluate(() => window.sim.setPrice('americano', 130));
    const panel = phone.locator('.main-menu .vk-sync');
    if (await panel.getAttribute('data-conflict') === null) {
      await panel.getByText('Сохранить в облако', { exact: true }).click({ timeout: 3000 }).catch(() => {});
    }
    await expect(panel).toHaveAttribute('data-conflict', '');
    await syncButton(phone).click();
    const dialog = phone.locator('.ya-compare');
    await expect(dialog.locator('section')).toHaveCount(2);
    await expect(dialog.locator('section').first()).toContainText('На устройстве:');
    await expect(dialog.locator('section').last()).toContainText('В облаке:');
    await expect(dialog.locator('section').last()).toContainText('Сохранено');
    const before = { ...cloud };
    await dialog.locator('[data-ya=cancel]').click();
    await expect(dialog).toHaveCount(0);
    expect(cloud).toEqual(before);
    await syncButton(phone).click();
    await dialog.locator('[data-ya=download]').click();
    expect((await snapshot(phone))[2]).toBe(130);
    await Promise.all([phone.waitForEvent('framenavigated', f => f === phone.mainFrame()), dialog.locator('[data-ya=confirm]').click()]);
    await expect(phone.locator('[data-menu=play]')).toBeVisible();
    expect((await snapshot(phone))[2]).toBe(140);
    expect(await phone.evaluate(() => localStorage.getItem('gorod-dela:save:ya-before-load'))).toContain('"price":130');
    expect(await phone.pageErrors()).toEqual([]);
    expect(await pc.pageErrors()).toEqual([]);
  } finally { await desktop.close(); await mobile.close(); }
});
test('SDK locale is used on first launch and manual Russian survives reload', async ({ context }) => {
  const page = await device(context, {}, 'en');
  await expect(page.locator('.main-menu h2')).toHaveText('Cornerstone Cafe');
  await page.locator('.menu-screen summary').click();
  await Promise.all([page.waitForEvent('framenavigated', f => f === page.mainFrame()), page.locator('[data-menu=lang][data-value=ru]').click()]);
  await expect(page.locator('.main-menu h2')).toHaveText('Город дела');
  expect(await page.pageErrors()).toEqual([]);
});

test('stale SDK snapshot cannot roll back confirmed price on reload', async ({ context }) => {
  const cloud = {};
  const page = await device(context, cloud);
  await page.evaluate(() => {
    window.sim.openCafe('kiosk');
    window.sim.setPrice('americano', 160);
  });
  await save(page);
  const stale = { ...cloud };
  await page.evaluate(() => window.sim.setPrice('americano', 150));
  await save(page);
  const expected = await snapshot(page);
  expect(expected[2]).toBe(150);
  expect(cloud.savedAt).toBeGreaterThan(stale.savedAt);
  await page.close();
  Object.assign(cloud, stale);
  const next = await context.newPage();
  await next.goto(origin + '/?season=off&lang=ru');
  const panel = next.locator('.main-menu .vk-sync');
  await expect(panel).toContainText('Копии различаются');
  await expect(panel).not.toContainText('Копия подтверждена SDK');
  expect(await snapshot(next)).toEqual(expected);
  await next.reload();
  await expect(panel).toContainText('Копии различаются');
  expect(await snapshot(next)).toEqual(expected);
  expect(cloud).toEqual(stale);
  const action = id => next.locator('[data-ya=' + id + ']').click();
  await syncButton(next).click();
  await action('upload');
  await action('cancel');
  expect(cloud).toEqual(stale);
  await syncButton(next).click();
  await action('upload');
  cloud.savedAt++;
  await action('confirm');
  await expect(panel).toContainText('Замена не подтверждена');
  expect(cloud.save).toBe(stale.save);
  const displaced = { ...cloud };
  await syncButton(next).click();
  await action('upload');
  await action('confirm');
  await expect(panel).toContainText('Копия подтверждена SDK');
  expect(await next.evaluate(() => JSON.parse(localStorage.getItem('gorod-dela:save:ya-before-upload')))).toEqual(displaced);
  expect(cloudGame(cloud).cafe.menu.find(item => item.id === 'americano').price).toBe(150);
});
