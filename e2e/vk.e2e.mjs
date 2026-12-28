import lz from 'lz-string';
import { test, expect } from '@playwright/test';

const origin = 'http://127.0.0.1:4188';
test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

// Only the transport is replaced. The VK QA bundle still runs its real Bridge SDK.
async function device(context, cloud, fault = {}) {
  await context.route('**/*', (route) =>
    new URL(route.request().url()).origin === origin ? route.continue() : route.abort(),
  );
  await context.exposeFunction('storage', (method, params) => {
    if (method === 'VKWebAppGetUserInfo') return {id:fault.owner ?? 42};
    if (method === 'VKWebAppStorageGet') {
      if (fault.read) return { error_type: 'client_error', error_data: { error_code: 23, error_reason: 'PRIVATE_PAYLOAD' } };
      return { keys: params.keys.map((key) => ({ key, value: cloud.get(key) ?? '' })) };
    }
    if (method === 'VKWebAppStorageSet') {
      if (!params.key.startsWith('gdqa_')) throw new Error('Unexpected VK namespace');
      if (fault.write) return { error_type: 'client_error' };
      if (params.key !== fault.drop) cloud.set(params.key, params.value);
    }
    return { result: true };
  });
  await context.addInitScript(() => {
    window.AndroidBridge = {};
    for (const method of ['VKWebAppGetUserInfo','VKWebAppInit', 'VKWebAppStorageGet', 'VKWebAppStorageSet']) {
      window.AndroidBridge[method] = async (raw) => {
        const params = JSON.parse(raw);
        const data = await window.storage(method, params);
        window.dispatchEvent(
          new CustomEvent('VKWebAppEvent', {
            detail: { type: method + (data.error_type ? 'Failed' : 'Result'), data: { ...data, request_id: params.request_id } },
          }),
        );
      };
    }
  });
  const page = await context.newPage();
  await page.goto(origin + '/?season=off');
  await expect(page.locator('[data-menu=play]')).toBeVisible();
  return page;
}

test('VK QA · write and read on a second device', async ({ context, browser }) => {
  const cloud = new Map();
  const phone = await device(context, cloud);
  await phone.locator('[data-menu=play]').tap();
  await phone.locator('[data-c=direct]').tap();
  await phone.locator('[data-action=open-cafe][data-item=cafe]').tap();
  await phone.locator('[data-c=buy]').tap();
  await expect(phone.locator('[data-step=venue]')).toBeVisible();
  await phone.locator('#menu-btn').tap();
  await phone.locator('.vk-sync button').first().tap();
  await expect(phone.locator('body')).toHaveAttribute('data-vk-cloud-status', 'запись проверена');
  expect(cloud.get('gdqa_day')).toBe('1');
  expect([...cloud.keys()].every((key) => key.startsWith('gdqa_'))).toBe(true);
  const desktop = await browser.newContext({ serviceWorkers: 'block' });
  try {
    const pc = await device(desktop, cloud);
    expect(await pc.evaluate(() => [window.sim.cafe.opened, window.sim.cash])).toEqual([true, 270000]);
    await expect(pc.locator('.vk-sync')).toContainText('270');
    expect(await pc.pageErrors()).toEqual([]);
  } finally {
    await desktop.close();
  }
  expect(await phone.pageErrors()).toEqual([]);
});

test('VK QA · failed read blocks cloud overwrite', async ({ context }) => {
  const cloud = new Map();
  const phone = await device(context, cloud, { read: true });
  await expect(phone.locator('body')).toHaveAttribute('data-vk-cloud-status', 'ошибка');
  await expect(phone.locator('.vk-sync button').first()).toBeDisabled();
  await phone.evaluate(() => window.dispatchEvent(new Event('pagehide')));
  // Queue behind pagehide, which now commits asynchronously in IndexedDB.
  await phone.evaluate(k => navigator.locks.request('gorod-dela:exclusive:'+k,()=>{}),key);
  expect(await phone.evaluate(() => !!localStorage.getItem('gorod-dela:vkqa:save:vk-42'))).toBe(true);
  expect(cloud.size).toBe(0);
  await phone.locator('.vk-sync summary').tap();
  const report = phone.getByLabel('Отчёт VK QA');
  await expect(report).toHaveValue(/Чтение при запуске · Ошибка клиента VK №23/);
  expect(await report.inputValue()).not.toContain('PRIVATE_PAYLOAD');
  await expect(report).toBeInViewport();
  await phone.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async value => { window.copied = value; } } });
  });
  await phone.getByText('Скопировать отчёт').tap();
  expect(await phone.evaluate(() => window.copied)).toBe(await report.inputValue());
  expect(await phone.pageErrors()).toEqual([]);
});

const key = 'gorod-dela:vkqa:save:vk-42';
const status = (page, value) => expect(page.locator('body')).toHaveAttribute('data-vk-cloud-status', value);
const play = (page) => page.locator('[data-menu=play]');
const sync = (page) => page.locator('.vk-sync button').first();
const state = (page) => page.evaluate(() => [window.sim.today, window.sim.cash, window.sim.cafe.opened]);
const oldGame = [20, 339824, true];
const newGame = [1, 350000, false];

function cloudState(cloud) {
  const count = Number(cloud.get('gdqa_n'));
  if (!count) return null;
  const encoded = Array.from({ length: count }, (_, i) => cloud.get('gdqa_' + i)).join('');
  const { day, cash, cafe } = JSON.parse(lz.decompressFromBase64(encoded)).main;
  return [day, cash, cafe.opened];
}

// Synthetic checkpoint matching the observed day, minute and cash. No player data.
async function prepareOld(page) {
  await page.evaluate(() => {
    const sim = window.sim;
    if (!sim.openCafe('kiosk')) throw new Error('Cannot create test kiosk');
    sim.day = 20;
    sim.time = 19 * 1440 + 381;
    sim.cash = 339824;
  });
  await sync(page).tap();
  await status(page, 'запись проверена');
  expect(await state(page)).toEqual(oldGame);
}

async function restart(page, success = true) {
  await page.locator('.main-menu [data-action=restart-ask]').tap();
  const confirm = page.locator('.main-menu [data-action=restart]');
  await expect(confirm).toBeVisible();
  await expect(confirm).toHaveText('Да, начать заново');
  if (!success) {
    await confirm.tap();
    await expect(page.locator('.restart-status')).toContainText('Сброс не подтверждён');
    return;
  }
  await Promise.all([page.waitForEvent('framenavigated', f => f === page.mainFrame()), confirm.tap()]);
  await expect(play(page)).toBeVisible();
  expect(await state(page)).toEqual(newGame);
}

test('VK QA · confirmed reset survives reload and starts the tutorial', async ({ context }) => {
  const cloud = new Map();
  const phone = await device(context, cloud);
  await prepareOld(phone);
  const previousId = await phone.evaluate(() => window.city.serialize().runId);
  expect(previousId).toBeTruthy();
  await restart(phone);
  const freshId = await phone.evaluate(() => window.city.serialize().runId);
  expect(freshId).toBeTruthy();
  expect(freshId).not.toBe(previousId);
  expect(['0', '1']).toContain(cloud.get('gdqa_day'));
  expect([null, newGame]).toContainEqual(cloudState(cloud));
  await sync(phone).tap();
  await status(phone, 'запись проверена');
  expect(cloud.get('gdqa_day')).toBe('1');
  await phone.reload();
  await play(phone).tap();
  expect(await phone.evaluate(() => window.city.serialize().runId)).toBe(freshId);
  await expect(phone.locator('[data-step=resident]')).toBeVisible();
  expect(await state(phone)).toEqual(newGame);
});

test('VK QA · rejected reset preserves the local and remote city', async ({ context }) => {
  const cloud = new Map();
  const fault = {};
  const phone = await device(context, cloud, fault);
  await prepareOld(phone);
  const original = new Map(cloud);
  fault.write = true;
  await restart(phone, false);
  await status(phone, 'ошибка');
  expect(await state(phone)).toEqual(oldGame);
  expect(await phone.evaluate(k => JSON.parse(localStorage.getItem(k)).main.day, key)).toBe(20);
  expect(cloud).toEqual(original);
  await expect(phone.getByLabel('Отчёт VK QA')).toHaveValue(/Сброс · Ошибка клиента VK/);
});

test('VK QA · acknowledged but missing header fails readback', async ({ context }) => {
  const cloud = new Map();
  const phone = await device(context, cloud, { drop: 'gdqa_n' });
  await sync(phone).tap();
  await status(phone, 'ошибка');
  expect(cloud.has('gdqa_0')).toBe(true);
  expect(cloud.has('gdqa_n')).toBe(false);
  await expect(phone.getByLabel('Отчёт VK QA')).toHaveValue(/Проверка записи · Неполный заголовок/);
  await expect(sync(phone)).toHaveText('Повторить сохранение');
  const before = new Map(cloud);
  await sync(phone).tap();
  await expect(sync(phone)).toBeEnabled();
  expect(cloud).toEqual(before);
  expect(await phone.evaluate(k => JSON.parse(localStorage.getItem(k)).main.cash, key)).toBe(350000);
});

async function saveNew(phone, cloud) {
  await restart(phone);
  await phone.evaluate(() => { window.sim.time = 401; });
  await sync(phone).tap();
  await status(phone, 'запись проверена');
  expect(cloud.get('gdqa_day')).toBe('1');
}

for (const choice of ['download', 'keep', 'offline']) {
  test('VK QA · day 20 vs reset day 1 · ' + choice, async ({ context, browser }) => {
    const cloud = new Map();
    const phone = await device(context, cloud);
    await prepareOld(phone);
    expect(cloudState(cloud)).toEqual(oldGame);
    const desktop = await browser.newContext({
      hasTouch: true, serviceWorkers: 'block', storageState: await context.storageState(),
    });
    try {
      // The offline profile starts only AFTER the reset and never saw a conflict flag.
      const online = choice === 'offline' ? null : await device(desktop, cloud);
      await saveNew(phone, cloud);
      expect(cloudState(cloud)).toEqual(newGame);
      const fresh = new Map(cloud);
      const pc = online ?? await device(desktop, cloud);
      expect(await state(pc)).toEqual(oldGame);
      await pc.evaluate(() => window.dispatchEvent(new Event('pagehide')));
      await expect(pc.locator('body')).toHaveAttribute('data-vk-cloud-status', /^(конфликт|запись проверена|ошибка)$/);
      const result = await pc.locator('body').getAttribute('data-vk-cloud-status');
      expect({ result, copy: cloudState(cloud) }).toEqual({ result: 'конфликт', copy: newGame });
      expect(cloud).toEqual(fresh);
      await sync(pc).tap();
      const box = pc.locator('.vk-sync');
      await expect(box).toContainText('разные партии');
      await expect(box).toContainText(/день 1, 06:41.*день 20, 06:21/);
      await box.getByText('Отмена').tap();
      expect(cloud).toEqual(fresh);
      expect(await state(pc)).toEqual(oldGame);
      await sync(pc).tap();
      await expect(box).toContainText('Загрузить и перезапустить');
      if (choice === 'keep') {
        await box.getByText('Заменить облачную копию местной').tap();
        await status(pc, 'запись проверена');
        expect(cloudState(cloud)).toEqual(oldGame);
        expect(await pc.evaluate(k => JSON.parse(localStorage.getItem(k)).main.day, key + ':before-vk-upload')).toBe(1);
      } else {
        await Promise.all([pc.waitForEvent('framenavigated', f => f === pc.mainFrame()), sync(pc).tap()]);
        await expect(play(pc)).toBeVisible();
        expect(await state(pc)).toEqual(newGame);
        expect(await pc.evaluate(k => JSON.parse(localStorage.getItem(k)).main.day, key + ':before-vk-load')).toBe(20);
        expect(cloudState(cloud)).toEqual(newGame);
      }
      expect(await pc.pageErrors()).toEqual([]);
    } finally {
      await desktop.close();
    }
  });
}

test('VK QA · offline device cannot refill an empty reset before the first save', async ({ context, browser }) => {
  const phone = await device(context, new Map());
  await prepareOld(phone);
  const desktop = await browser.newContext({
    hasTouch: true, serviceWorkers: 'block', storageState: await context.storageState(),
  });
  try {
    const reset = new Map([['gdqa_n', '0'], ['gdqa_day', '0'], ['gdqa_at', '500']]);
    const before = new Map(reset);
    const pc = await device(desktop, reset);
    await status(pc, 'конфликт');
    await pc.evaluate(() => window.dispatchEvent(new Event('pagehide')));
    await sync(pc).tap();
    await expect(pc.locator('.vk-sync')).toContainText('После сброса в облаке пока нет новой игры');
    expect(await state(pc)).toEqual(oldGame);
    expect(reset).toEqual(before);
    await status(pc, 'конфликт');
  } finally {
    await desktop.close();
  }
});

test('VK QA · diagnostic survives a failed write and reload without clipboard access', async ({ context }) => {
  const fault = { write: true };
  const phone = await device(context, new Map(), fault);
  // Trigger the write via the lifecycle hook so autosave cannot replace the button mid-tap.
  await phone.evaluate(() => window.dispatchEvent(new Event("pagehide")));
  await status(phone, 'ошибка');
  const report = phone.getByLabel('Отчёт VK QA');
  await expect(report).toHaveValue(/Запись · Ошибка клиента VK/);
  const original = await report.inputValue();
  fault.write = false;
  await phone.reload();
  await expect(play(phone)).toBeVisible();
  await phone.locator('.vk-sync summary').tap();
  await expect(report).toHaveValue(original);
  await phone.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', { value: undefined });
    window.dispatchEvent(new Event('vk-cloud-change'));
  });
  await expect(report).toBeVisible();
  await phone.getByText('Скопировать отчёт').tap();
  await expect(phone.getByText('Скопируй выделенный текст')).toBeVisible();
  expect(await report.evaluate(el => el.value.slice(el.selectionStart, el.selectionEnd))).toBe(original);
  expect(await phone.pageErrors()).toEqual([]);
});

test('VK QA · mobile toolbar survives rotation under the QA banner', async ({ context }) => {
  const phone = await device(context, new Map());
  await phone.locator('[data-menu=play]').tap();
  await phone.locator('[data-c=skip]').tap();
  const toggle = phone.locator('#map-tools');
  await toggle.tap();
  await expect(phone.locator('#topbar #zoom')).toBeVisible();
  await phone.setViewportSize({ width: 932, height: 430 });
  await expect(phone.locator('#game #zoom')).toBeVisible();
  await expect(phone.locator('#menu-top')).toBeVisible();
  await phone.setViewportSize({ width: 430, height: 932 });
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  expect((await phone.locator('#topbar').boundingBox()).y).toBeGreaterThanOrEqual(22);
  await phone.locator('[data-role=pause]').tap();
  await phone.locator('#menu-btn').tap();
  await expect(phone.locator('[data-menu=play]')).toBeVisible();
  expect(await phone.pageErrors()).toEqual([]);
});

for (const changed of [false, true]) {
  test('VK QA · manual retry after failure, remote changed=' + changed, async ({ context }) => {
    const cloud = new Map();
    const fault = { write: true };
    const phone = await device(context, cloud, fault);
    await phone.evaluate(() => window.dispatchEvent(new Event('pagehide')));
    await status(phone, 'ошибка');
    fault.write = false;
    if (changed) {
      cloud.set('gdqa_at', String(Date.now()));
      cloud.set('gdqa_day', '0');
      cloud.set('gdqa_n', '0');
    }
    const before = new Map(cloud);
    await phone.getByRole('button', { name: 'Повторить сохранение' }).tap();
    await status(phone, changed ? 'конфликт' : 'запись проверена');
    if (changed) expect(cloud).toEqual(before);
    else expect(cloud.get('gdqa_day')).toBe('1');
  });
}

test('008 VK account switch before upload stops the old queue',async ({context})=>{
  const cloud=new Map(), fault={owner:42};
  const page=await device(context,cloud,fault);
  fault.owner=43;
  await page.evaluate(()=>{
    window.sim.openCafe('kiosk');
    window.sim.setPrice('americano',200);
    window.dispatchEvent(new Event('pagehide'));
  });
  await page.waitForFunction(()=>!!localStorage.getItem('gorod-dela:vkqa:save:vk-43:committed-v1'));
  expect(cloud.size).toBe(0);
  await page.waitForFunction(()=>window.sim);
  expect(await page.evaluate(()=>window.sim.cafe.opened)).toBe(false);
});
