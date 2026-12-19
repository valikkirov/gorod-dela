import { test, expect } from '@playwright/test';

const origin = 'http://127.0.0.1:4188';
test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

// Only the transport is replaced. The VK QA bundle still runs its real Bridge SDK.
async function device(context, cloud, failRead = false) {
  await context.route('**/*', (route) =>
    new URL(route.request().url()).origin === origin ? route.continue() : route.abort(),
  );
  await context.exposeFunction('storage', (method, params) => {
    if (method === 'VKWebAppStorageGet') {
      if (failRead) return { error_type: 'client_error' };
      return { keys: params.keys.map((key) => ({ key, value: cloud.get(key) ?? '' })) };
    }
    if (method === 'VKWebAppStorageSet') cloud.set(params.key, params.value);
    return { result: true };
  });
  await context.addInitScript(() => {
    window.AndroidBridge = {};
    for (const method of ['VKWebAppInit', 'VKWebAppStorageGet', 'VKWebAppStorageSet']) {
      window.AndroidBridge[method] = async (raw) => {
        const params = JSON.parse(raw);
        const data = await window.storage(method, params);
        window.dispatchEvent(
          new CustomEvent('VKWebAppEvent', {
            detail: { type: method + 'Result', data: { ...data, request_id: params.request_id } },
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
  const phone = await device(context, cloud, true);
  await expect(phone.locator('body')).toHaveAttribute('data-vk-cloud-status', 'ошибка');
  await expect(phone.locator('.vk-sync button').first()).toBeDisabled();
  await phone.evaluate(() => window.dispatchEvent(new Event('pagehide')));
  expect(await phone.evaluate(() => !!localStorage.getItem('gorod-dela:vkqa:save'))).toBe(true);
  expect(cloud.size).toBe(0);
  expect(await phone.pageErrors()).toEqual([]);
});
