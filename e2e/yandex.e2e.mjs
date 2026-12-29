import { test, expect } from '@playwright/test';
import lz from 'lz-string';
const { decompressFromBase64 } = lz;
const origin = 'http://127.0.0.1:4190';
async function device(context, state, locale = 'ru', seeded = false) {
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
        getUniqueID: () => "test", isAuthorized: () => true,
        getData: () => window.mockYaRead(),
        setData: (data, flush) => window.mockYaWrite(data, flush),
      }),
    }) };
  }, locale);
  const page = await context.newPage();
  await page.goto(origin + '/?season=off&lang=ru' + (seeded ? '&seed=42' : ''));
  await expect(page.locator(seeded ? '#speeds [data-role=pause]' : '[data-menu=play]')).toBeVisible();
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
    expect(await phone.evaluate(() => localStorage.getItem('gorod-dela:save:ya-owner:user:test:ya-before-load'))).toContain('"price":130');
    expect(await phone.pageErrors()).toEqual([]);
    expect(await pc.pageErrors()).toEqual([]);
  } finally { await desktop.close(); await mobile.close(); }
});
test('SDK locale on first launch, instant RU/EN and manual choice survives reload', async ({ context }) => {
  const page = await device(context, {}, 'en');
  await expect(page.locator('.main-menu h2')).toHaveText('Cornerstone Cafe');
  await page.evaluate(() => { window.localeSession = window.city; });
  let navigations = 0;
  page.on('request', r => { if (r.isNavigationRequest() && r.frame() === page.mainFrame()) navigations++; });
  await page.locator('.menu-screen summary').click();
  await page.locator('[data-menu=lang][data-value=ru]').click();
  await expect(page.locator('.main-menu h2')).toHaveText('Город дела');
  expect(await page.evaluate(() => window.localeSession === window.city)).toBe(true);
  expect(navigations).toBe(0);
  await page.reload();
  await expect(page.locator('.main-menu h2')).toHaveText('Город дела');
  expect(await page.pageErrors()).toEqual([]);
});

for (const mobile of [false, true]) test(`instant stock localization and preserved session (${mobile ? 'mobile' : 'desktop'})`, async ({ browser }) => {
  const context = await browser.newContext({viewport: mobile ? {width:390,height:844} : {width:1440,height:900}, hasTouch:mobile});
  try {
    const page = await device(context, {}, 'ru', true);
    const pause = page.locator('#speeds [data-role=pause]');
    if (!await pause.evaluate(el=>el.classList.contains('paused'))) await pause.click();
    if (mobile) await page.locator("#grip").click();
    await page.locator('#panel [data-action=open-cafe][data-item=kiosk]').click();
    await page.evaluate(() => {
      window.sim.cafe.rename('Молоко');
      window.sim.setPrice('americano', 150);
    });
    await expect(page.locator('.biz-name')).toBeVisible();
    // Open premises management while leaving the underlying simulation intact.
    await page.locator('#panel').getByRole('button', {name:'Меню',exact:true}).click();
    await page.locator('#panel [data-action=tab][data-item=stock]').last().click();
    const stock = page.locator('#panel .subtabs [data-item=stock]');
    await expect(stock).toHaveClass(/active/);
    if (mobile) await page.locator('#map-tools').click();
    await page.locator('#zoom [data-zoom=in]').click();
    await page.evaluate(() => { window.localeSession = {city:window.city,scene:window.scene}; });
    const state = () => page.evaluate(() => ({state:JSON.stringify(window.city.serialize()),view:{...window.scene.view},same:window.localeSession.city===window.city && window.localeSession.scene===window.scene}));
    const original = await state();
    let navigations = 0;
    page.on('request', r => { if (r.isNavigationRequest() && r.frame() === page.mainFrame()) navigations++; });
    await page.locator('.lang-switch:visible').click();
    await expect(stock).toHaveText('Stock');
    await expect(page.locator('#panel')).toContainText('Milk');
    await expect(page.locator('#panel')).toContainText('Молоко');
    await expect(pause).toHaveClass(/paused/);
    expect(await state()).toEqual(original);
    await page.locator('.lang-switch:visible').click();
    await expect(stock).toHaveText('Склад');
    expect(await state()).toEqual(original);
    await pause.click();
    const before = await page.evaluate(() => window.sim.time);
    await page.locator('.lang-switch:visible').click();
    await expect(stock).toHaveText('Stock');
    await expect(pause).not.toHaveClass(/paused/);
    await expect.poll(() => page.evaluate(() => window.sim.time), {timeout:15000}).toBeGreaterThan(before);
    expect(navigations).toBe(0);
    expect(await page.pageErrors()).toEqual([]);
  } finally { await context.close(); }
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
  expect(await next.evaluate(() => JSON.parse(localStorage.getItem('gorod-dela:save:ya-owner:user:test:ya-before-upload')))).toEqual(displaced);
  expect(cloudGame(cloud).cafe.menu.find(item => item.id === 'americano').price).toBe(150);
});

for (const fault of ['both', 'quota', 'cloud-recovery']) test('005 protects damaged local save: ' + fault, async ({context}, testInfo) => {
  const state = fault === 'cloud-recovery' ? {} : {save:'corrupt-remote',savedAt:1};
  if (fault === 'cloud-recovery') {
    const source = await context.browser().newContext();
    try {
      const first = await device(source, state);
      await first.evaluate(() => { window.sim.openCafe('kiosk'); window.sim.setPrice('americano',150); });
      await save(first);
    } finally { await source.close(); }
  }
  const expected = {...state};
  await context.addInitScript(fault => {
    if (!sessionStorage.getItem('prepared')) {
      localStorage.setItem('gorod-dela:save:ya-owner:user:test','corrupt-local');
      sessionStorage.setItem('prepared','1');
    }
    if (fault === 'quota') {
      const set = Storage.prototype.setItem;
      Storage.prototype.setItem = function(k,v) {
        if (k.includes(':ya-damaged:')) throw new DOMException('Full','QuotaExceededError');
        return set.call(this,k,v);
      };
    }
  },fault);
  // Same isolated SDK as device(), with a recovery dialog instead of the play menu.
  await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await context.exposeFunction('readRecovery', () => ({...state}));
  await context.exposeFunction('writeRecovery', data => Object.assign(state,data));
  await context.addInitScript(lang => {
    window.YaGames = {init:async()=>({
      environment:{i18n:{lang}}, features:{LoadingAPI:{ready(){}},GameplayAPI:{start(){},stop(){}}}, on(){},
      getPlayer:async()=>({getUniqueID:()=>"test",isAuthorized:()=>true,getData:()=>window.readRecovery(),setData:data=>window.writeRecovery(data)}),
    })};
  },fault === 'quota' ? 'en' : 'ru');
  const page = await context.newPage();
  await page.goto(origin+'/?season=off');
  const accept = page.locator('[data-recover]');
  await expect(accept).toBeVisible();
  await testInfo.attach('recovery-'+fault,{body:await page.screenshot(),contentType:'image/png'});
  const local = () => page.evaluate(()=>localStorage.getItem('gorod-dela:save:ya-owner:user:test'));
  if (fault === 'both') {
    await page.waitForTimeout(6200);
    await page.evaluate(()=>window.dispatchEvent(new Event('pagehide')));
    expect(await local()).toBe('corrupt-local');
    await page.reload();
    await expect(accept).toBeVisible();
  }
  expect(await local()).toBe('corrupt-local');
  expect(state).toEqual(expected);
  await expect(accept).toHaveAttribute('data-recover',fault === 'cloud-recovery' ? 'cloud' : 'new');
  await accept.click();
  if (fault === 'quota') {
    await expect(page.locator('.save-recovery')).toContainText('Replacement cancelled');
    expect(await local()).toBe('corrupt-local');
  } else {
    await expect(page.locator('[data-menu=play]')).toBeVisible();
    expect(await page.evaluate(()=>localStorage.getItem('gorod-dela:save:ya-owner:user:test:ya-damaged:1'))).toBe('corrupt-local');
    expect(JSON.parse(await local()).city).toBe(1);
    if (fault === 'cloud-recovery') expect((await snapshot(page))[2]).toBe(150);
  }
  if (fault !== 'cloud-recovery') expect(state).toEqual(expected);
});

test('005 bakery hint follows keyboard locale without losing the open dialog', async ({context}) => {
  const page = await device(context,{},'ru',true);
  await page.evaluate(()=>{
    window.sim.cash = 1500000;
    document.querySelector('[data-action=open-cafe][data-item=cafe]').click();
    window.city.openDistrict();
  });
  const hint = page.locator('.overlay [role=dialog]');
  await expect(hint).toContainText('Можно открыть пекарню');
  const toggle = page.locator('#lang-switch');
  await toggle.focus();
  await page.keyboard.press('Enter');
  await expect(hint).toContainText(/bakery/i);
  await expect(hint).not.toContainText(/[а-яё]/i);
  await page.keyboard.press('Enter');
  await expect(hint).toContainText('Можно открыть пекарню');
  await hint.locator('[data-choice=later]').click();
  await expect(hint).toHaveCount(0);
});

test('005 English tutorial introduces the speaker by her own name', async ({context}) => {
  const page = await device(context,{},'en');
  await page.locator('[data-menu=tutorial]').click();
  const bubble = page.locator('.coach-bubble');
  await expect(bubble).toContainText('Mrs. Evelyn Finch');
  await expect(bubble).toContainText('I’m Evelyn Finch');
});

test('005 existing RU reports and district paper switch to EN with custom venue intact', async ({context}) => {
  const page = await device(context,{},'ru',true);
  await page.evaluate(()=>{
    const pause = document.querySelector('[data-role=pause]');
    if (!pause.classList.contains('paused')) pause.click();
    document.querySelector('[data-action=open-cafe][data-item=cafe]').click();
    window.sim.cafe.rename('Луна QA');
    window.sim.setPrice('americano',150);
    window.sim.cash = 500000;
    // The supplier dialog appears at 06:00. Stop inside the morning, not on
    // a fractional simulation step immediately before the trigger.
    const morning = 1440 * 8 + 6 * 60 + 5;
    window.sim.advance(morning - window.sim.time);
    if (!window.sim.pendingEvent) throw Error('Expected the day-nine morning event');
  });
  await page.locator('[data-choice=later]').first().click();
  const panel = page.locator('#panel');
  await expect(panel).toContainText('Ульяна написала');
  await page.locator('#lang-switch').click();
  await expect(panel).toContainText('Lucy posted in the building chat');
  await expect(panel).toContainText('Claire is now a regular');
  await expect(panel).toContainText('Луна QA');
  await panel.locator('[data-action=back]').first().click();
  await panel.locator('[data-action=chronicle]').click();
  const paper = page.locator('dialog.paper');
  await expect(paper).toContainText('Leo came in for the first time. Nina is now a regular.');
  await expect(paper).toContainText('Луна QA');
  await paper.locator('button').click();
  await page.locator('#lang-switch').click();
  await panel.locator('[data-action=chronicle]').click();
  await expect(paper).toContainText('Лёша впервые зашёл');
});

const slotKey = 'gorod-dela:save:ya-owner:user:test';
let fixture170;
async function prepareTabs(browser, context, mode) {
  if (!fixture170) {
    const seed = await browser.newContext();
    try {
      const source = await device(seed, {}, 'ru', true);
      fixture170 = await source.evaluate(() => {
        window.sim.openCafe('kiosk');
        window.sim.setPrice('americano', 170);
        return JSON.stringify(window.city.serialize());
      });
    } finally { await seed.close(); }
  }
  const state = { save: lz.compressToBase64(fixture170), savedAt: 123 };
  const writes = [];
  await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  let reads=0;
  await context.exposeFunction('readSlot', () => { reads++; return {...state}; });
  await context.exposeFunction('writeSlot', data => { writes.push(data); Object.assign(state, data); });
  await context.addInitScript(({key, raw, mode}) => {
    if (!localStorage.getItem('prepared')) {
      localStorage.setItem(key, mode === 'recovery-race' ? 'broken' : raw);
      localStorage.setItem(key + ':ya-local-date', '123');
      localStorage.setItem('prepared', '1');
    }
    if (mode === 'no-lock') Object.defineProperty(navigator, 'locks', {value: undefined});
    window.YaGames = { init: async () => ({
      environment: { i18n: { lang: 'ru' } },
      features: { LoadingAPI: { ready() {} }, GameplayAPI: { start() {}, stop() {} } },
      on() {},
      getPlayer: async () => ({
        getUniqueID: () => "test", isAuthorized: () => true,
        getData: async () => {
          if (mode === 'offline') throw Error('offline');
          return window.readSlot();
        },
        setData: data => window.writeSlot(data),
      }),
    }) };
  }, {key:slotKey, raw:fixture170, mode});
  async function tab() {
    const page = await context.newPage();
    await page.goto(origin + '/?season=off');
    await page.locator(mode === 'no-lock' ? '[data-save-blocked]' : mode === 'recovery-race' ? '[data-recover]' : '[data-menu=play]').waitFor();
    return page;
  }
  return { tab, writes, state, reads:()=>reads };
}
const stored = page => page.evaluate(k => [localStorage.getItem(k), localStorage.getItem(k + ':ya-local-date')], slotKey);
const priceOf = main => main.cafe.menu.find(i => i.id === 'americano').price;
const attempt = (page, price) => page.evaluate(value => {
  window.sim.setPrice('americano', value);
  window.dispatchEvent(new Event('pagehide'));
}, price);

test('006 two tabs: natural autosave 170 → 200, winner closes first, reload stale tab', async ({ browser, context }) => {
  const {tab, writes} = await prepareTabs(browser, context, 'offline');
  const a = await tab(), b = await tab();
  expect((await snapshot(a))[2]).toBe(170);
  await b.evaluate(() => window.sim.setPrice('americano', 200));
  await a.waitForFunction(k => JSON.parse(localStorage.getItem(k)).main.cafe.menu.find(i => i.id === 'americano').price === 200, slotKey);
  const saved = await stored(a);
  await b.close();
  await a.locator('[data-save-blocked] button').waitFor();
  expect(await stored(a)).toEqual(saved);
  await a.locator('[data-save-blocked] button').click();
  await a.locator('[data-menu=play]').waitFor();
  expect((await snapshot(a))[2]).toBe(200);
  expect(writes).toEqual([]);
});

test('006 three simultaneous pagehide saves, stale tabs close first', async ({ browser, context }) => {
  const {tab, state, writes} = await prepareTabs(browser, context, 'online');
  const pages = [await tab(), await tab(), await tab()];
  const prices = [180,190,200];
  // Hold the real origin lock until all three documents have requested a write.
  await pages[0].evaluate(k => new Promise(ready => {
    void navigator.locks.request('gorod-dela:exclusive:' + k, () => new Promise(release => {
      window.releaseLock = release;
      ready();
    }));
  }), slotKey);
  await Promise.all(pages.map((page,i) => attempt(page, prices[i])));
  await pages[0].waitForFunction(async k => (await navigator.locks.query()).pending.filter(l => l.name === 'gorod-dela:exclusive:' + k).length >= 3, slotKey);
  await pages[0].evaluate(() => window.releaseLock());
  await expect.poll(() => writes.length).toBeGreaterThan(0);
  const price = priceOf(cloudGame(state));
  expect(prices).toContain(price);
  const winner = pages[prices.indexOf(price)];
  for (const page of pages.filter(p => p !== winner)) {
    await page.locator('[data-save-blocked]').waitFor();
    await attempt(page, 170);
    await page.close();
  }
  expect(priceOf(JSON.parse((await stored(winner))[0]).main)).toBe(price);
  await winner.close();
  expect((await snapshot(await tab()))[2]).toBe(price);
  expect(writes.every(data => priceOf(cloudGame(data)) === price)).toBe(true);
});

for (const mode of ['no-lock','quota','denied','date']) {
  test('006 protects original snapshot, date and cloud on ' + mode, async ({browser, context}) => {
    const {tab, writes} = await prepareTabs(browser, context, mode);
    const page = await tab();
    if (mode !== 'no-lock') {
      await page.evaluate(({key,mode}) => {
        const original = Storage.prototype.setItem;
        Storage.prototype.setItem = function(k,v) {
          if (k === key + (mode === 'date' ? ':ya-local-date' : '')) {
            throw new DOMException('refused', mode === 'denied' ? 'SecurityError' : 'QuotaExceededError');
          }
          return original.call(this,k,v);
        };
      }, {key:slotKey, mode});
      await attempt(page, 200);
    }
    await page.locator('[data-save-blocked]').waitFor();
    expect(await stored(page)).toEqual([fixture170,'123']);
    expect(writes).toEqual([]);
  });
}

test('006 recovery consent cannot replace a save repaired by another tab', async ({browser,context}) => {
  const {tab,writes} = await prepareTabs(browser, context, 'recovery-race');
  const stale = await tab(), active = await tab();
  await active.locator('[data-recover=cloud]').click();
  await active.locator('[data-menu=play]').waitFor();
  await attempt(active,200);
  await active.waitForFunction(k => JSON.parse(localStorage.getItem(k)).main.cafe.menu.find(i => i.id === 'americano').price === 200, slotKey);
  const committed = await stored(active);
  await stale.locator('[data-recover=cloud]').click();
  await stale.locator('[data-save-blocked]').waitFor();
  expect(await stored(stale)).toEqual(committed);
  expect(await stale.evaluate(k => localStorage.getItem(k + ':ya-damaged:1'),slotKey)).toBe('broken');
  expect(writes.every(data => priceOf(cloudGame(data)) === 200)).toBe(true);
});

// FIX-007. Inspect the transaction result, independently of the legacy mirror.
const checkpoint = page => page.evaluate(key => new Promise((resolve,reject) => {
  const request = indexedDB.open('gorod-dela-yandex');
  request.onerror = () => reject(request.error);
  request.onsuccess = () => {
    const db = request.result;
    const get = db.transaction('cities').objectStore('cities').get(key);
    get.onerror = () => reject(get.error);
    get.onsuccess = () => { db.close(); resolve(get.result); };
  };
}),slotKey);

test('007 old client can change the mirror but cannot change the committed city', async ({browser,context}) => {
  const {tab} = await prepareTabs(browser,context,'offline');
  const p = await tab();
  await attempt(p,200);
  await expect.poll(async () => priceOf(JSON.parse((await checkpoint(p)).raw).main)).toBe(200);
  const committed = await checkpoint(p);
  await p.evaluate(({key,raw}) => {
    localStorage.setItem(key,raw);
    localStorage.setItem(key+':ya-local-date','9999999999999');
  },{key:slotKey,raw:fixture170});
  const fresh = await tab();
  expect((await snapshot(fresh))[2]).toBe(200);
  expect(await checkpoint(fresh)).toEqual(committed);
  expect(await stored(fresh)).toEqual([committed.raw,committed.date]);
  expect(await fresh.evaluate(k => localStorage.getItem(k+':ya-displaced'),slotKey)).toBe(fixture170);
});

for (const action of ['reload','close']) test('007 recover pending change on '+action, async ({browser,context}) => {
  const {tab} = await prepareTabs(browser,context,'offline');
  let p = await tab();
  await p.evaluate(() => window.sim.setPrice('americano',200));
  if (action === 'reload') await p.reload();
  else { await p.close({runBeforeUnload:true}); p = await tab(); }
  await p.locator('[data-menu=play]').waitFor();
  expect((await snapshot(p))[2]).toBe(200);
  expect(priceOf(JSON.parse((await checkpoint(p)).raw).main)).toBe(200);
});

for (const mode of ['readback','rollback','transaction']) test('007 fail closed on '+mode, async ({browser,context}) => {
  const {tab,writes} = await prepareTabs(browser,context,'online');
  const p = await tab();
  const old = await checkpoint(p);
  await p.evaluate(({mode,key}) => {
    const set = Storage.prototype.setItem, get = Storage.prototype.getItem;
    let changed = false;
    Storage.prototype.setItem = function(k,v) {
      if (mode === 'rollback' && (k === key+':ya-local-date' || (changed && k === key))) throw Error('full');
      set.call(this,k,v);
      if (k === key) changed = true;
    };
    Storage.prototype.getItem = function(k) {
      if (mode === 'readback' && changed && k === key) throw Error('denied');
      return get.call(this,k);
    };
    if (mode === 'transaction') IDBObjectStore.prototype.put = function() { this.transaction.abort(); throw Error('abort'); };
  },{mode,key:slotKey});
  await attempt(p,200);
  await p.locator('[data-save-blocked]').waitFor();
  expect(await checkpoint(p)).toEqual(old);
  await p.reload();
  await p.locator('[data-menu=play]').waitFor();
  expect(await stored(p)).toEqual([old.raw,old.date]);
  expect(writes).toEqual([]);
});

for (const phase of ['prepare','finalize']) test('007 interrupted reset at '+phase, async ({browser,context}) => {
  const {tab,writes,state} = await prepareTabs(browser,context,'online');
  const p = await tab();
  await p.evaluate(({key,phase}) => {
    const set = Storage.prototype.setItem;
    let n = 0;
    Storage.prototype.setItem = function(k,v) {
      if (k === key+':ya-revision' && ++n === (phase === 'prepare' ? 1 : 2)) throw Error('quota');
      set.call(this,k,v);
    };
  },{key:slotKey,phase});
  await p.locator('[data-action=restart-ask]').click();
  await p.locator('[data-action=restart]').click();
  await p.locator('[data-save-blocked]').waitFor();
  expect(await p.evaluate(k => localStorage.getItem(k+':ya-before-reset'),slotKey)).toBe(fixture170);
  expect(writes.length).toBe(phase === 'prepare' ? 0 : 1);
  expect(state.save === null).toBe(phase === 'finalize');
  await p.reload();
  await p.locator('[data-menu=play]').waitFor();
  const head = await checkpoint(p);
  expect(head.reset).toBeUndefined();
  expect(head.raw).toBe(phase === 'prepare' ? fixture170 : null);
  expect(writes.length).toBe(phase === 'prepare' ? 0 : 1);
});

test('007 unavailable IndexedDB cannot reopen an old writable mirror',async ({browser,context}) => {
  const {tab,writes} = await prepareTabs(browser,context,'online');
  const first = await tab();
  await first.close();
  await context.addInitScript(() => {
    Object.defineProperty(window,'indexedDB',{get() { throw new DOMException('denied','SecurityError'); }});
  });
  const page = await context.newPage();
  await page.goto(origin+'/?season=off');
  await page.locator('[data-save-blocked]').waitFor();
  expect(await stored(page)).toEqual([fixture170,'123']);
  expect(writes).toEqual([]);
});

test('007 a rejected reset backup prevents any cloud deletion',async ({browser,context}) => {
  const {tab,writes,state} = await prepareTabs(browser,context,'online');
  const p = await tab();
  const old = await checkpoint(p);
  await p.evaluate(() => {
    const set = Storage.prototype.setItem;
    Storage.prototype.setItem = function(k,v) {
      if (k.endsWith(':ya-before-reset')) throw new DOMException('full','QuotaExceededError');
      set.call(this,k,v);
    };
  });
  await p.locator('[data-action=restart-ask]').click();
  await p.locator('[data-action=restart]').click();
  await expect(p.locator('.restart-status')).toContainText('Сброс не подтверждён');
  expect(await checkpoint(p)).toEqual(old);
  expect(writes).toEqual([]);
  expect(state.save).toBe(lz.compressToBase64(fixture170));
});

for (const changed of [false,true]) test('007 migration accepts only the exact restored city, edited='+changed,async ({browser,context}) => {
  const {tab,writes} = await prepareTabs(browser,context,'offline');
  const p = await tab();
  await p.evaluate(({key,changed}) => {
    const restored = window.city.serialize();
    if (changed) restored.main.cash += 5;
    localStorage.setItem(key,JSON.stringify(restored));
    localStorage.setItem(key+':ya-local-date','456');
  },{key:slotKey,changed});
  await attempt(p,200);
  if (changed) {
    await p.locator('[data-save-blocked]').waitFor();
    expect((await checkpoint(p)).raw).toBe(fixture170);
  } else {
    await expect.poll(async () => priceOf(JSON.parse((await checkpoint(p)).raw).main)).toBe(200);
  }
  expect(writes).toEqual([]);
});

test('008 quarantine invalid close and restore previous city from menu', async ({browser,context})=>{
  const {tab,writes}=await prepareTabs(browser,context,'offline');
  const p=await tab();
  await attempt(p,200);
  await expect.poll(async()=>priceOf(JSON.parse((await checkpoint(p)).raw).main)).toBe(200);
  await p.evaluate(k=>localStorage.setItem(k+':ya-close:broken','{'),slotKey);
  await p.reload();
  await p.locator('[data-menu=play]').waitFor();
  expect((await snapshot(p))[2]).toBe(200);
  expect(await p.evaluate(k=>localStorage.getItem(k+':ya-invalid-close:broken'),slotKey)).toBe('{');
  await p.locator('[data-backups]').click();
  p.once('dialog',d=>d.accept());
  await Promise.all([p.waitForEvent('framenavigated',f=>f===p.mainFrame()),p.locator('[data-backup]').first().click()]);
  await p.locator('[data-menu=play]').waitFor();
  await expect.poll(async()=>priceOf(JSON.parse((await checkpoint(p)).raw).main)).toBe(170);
  expect(writes).toEqual([]);
});

test('008 exhausted SDK budget survives restart',async ({browser,context})=>{
  const {tab,writes,reads}=await prepareTabs(browser,context,'online');
  const p=await tab();
  await p.evaluate(()=>new Promise((resolve,reject)=>{
    const r=indexedDB.open('gorod-dela-ya-budget');
    r.onsuccess=()=>{
      const db=r.result,tx=db.transaction('cities','readwrite');
      tx.objectStore('cities').put({raw:JSON.stringify({get:Array(100).fill(Date.now()),set:[]}),revision:null,date:null},'sdk');
      tx.oncomplete=()=>{db.close();resolve()};tx.onabort=()=>reject(tx.error);
    };
  }));
  const calls=reads();
  expect(calls).toBeGreaterThan(0);
  await p.reload();
  await p.locator('[data-menu=play]').waitFor();
  await attempt(p,200);
  await expect.poll(async()=>priceOf(JSON.parse((await checkpoint(p)).raw).main)).toBe(200);
  expect(reads()).toBe(calls);
  expect(writes).toEqual([]);
});

// 010: a single browser profile and independent, synthetic SDK accounts.
const legacyKey = 'gorod-dela:save';
async function profiles(context, legacy = null, initialCloud) {
  const writes = [];
  const clouds = new Map();
  if (initialCloud) clouds.set("A",initialCloud);
  await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await context.exposeFunction('profileRead', id => ({ ...clouds.get(id) }));
  await context.exposeFunction('profileWrite', (id,data,flush) => {
    if (flush !== true) throw Error('Missing confirmation');
    writes.push(id);
    clouds.set(id,{...data});
  });
  await context.addInitScript(({key,legacy,origin}) => {
    if (location.origin !== origin) return;
    if (!localStorage.identity) {
      localStorage.identity = 'A';
      if (legacy) localStorage.setItem(key,legacy);
    }
    window.YaGames = {init:async()=>({
      features:{LoadingAPI:{ready(){}},GameplayAPI:{start(){},stop(){}}},on(){},
      getPlayer:async()=>{
        const id = localStorage.identity;
        const signed = localStorage.guest !== '1';
        const current = () => (localStorage.guest === '1' ? 'guest-' : '') + localStorage.identity;
        return {
          getUniqueID:()=>id, isAuthorized:()=>signed,
          getData:async()=>{
            const data = await window.profileRead(current());
            if (window.swapDuringRead) localStorage.identity = 'B';
            return data;
          },
          setData:(data,flush)=>window.profileWrite(current(),data,flush),
        };
      },
    })};
  },{key:legacyKey,legacy,origin});
  const page = await context.newPage();
  await page.goto(origin+'/?season=off&lang=ru');
  const ready = () => page.locator('[data-menu=play]').waitFor();
  const change = async (id,guest=false) => {
    await page.evaluate(([id,guest])=>{
      localStorage.identity=id;
      localStorage.guest=guest?'1':'0';
    },[id,guest]);
    await page.reload();
    await ready();
  };
  return {page,writes,clouds,change,ready};
}

test('010 RC-YA-01 empty B, populated B, guest with same ID and return to A',async({context})=>{
  const {page,writes,clouds,change,ready} = await profiles(context);
  await ready();
  const edit = async price=>{
    await page.evaluate(price=>{
      if (!sim.cafe.opened) sim.openCafe('kiosk');
      sim.setPrice('americano',price);
    },price);
    await save(page);
  };
  await edit(220);
  expect(priceOf(cloudGame(clouds.get('A')))).toBe(220);
  await change('B');
  expect(await page.evaluate(()=>sim.cafe.opened)).toBeFalsy();
  expect(writes).not.toContain('B');
  await edit(130);
  await change('A',true);
  expect(await page.evaluate(()=>sim.cafe.opened)).toBeFalsy();
  await edit(180);
  await change('A');
  expect((await snapshot(page))[2]).toBe(220);
  await change('B');
  expect((await snapshot(page))[2]).toBe(130);
  expect(priceOf(cloudGame(clouds.get('guest-A')))).toBe(180);
});

test('010 owner changes during cloud preflight, old queue cannot send',async({context})=>{
  const {page,writes,ready} = await profiles(context);
  await ready();
  await page.evaluate(()=>{
    sim.openCafe('kiosk');
    sim.setPrice('americano',220);
    window.swapDuringRead=true;
    dispatchEvent(new Event('pagehide'));
  });
  await page.locator('[data-save-blocked]').waitFor();
  await page.evaluate(()=>dispatchEvent(new Event('pagehide')));
  await page.reload();
  await ready();
  expect(await page.evaluate(()=>sim.cafe.opened)).toBeFalsy();
  expect(writes).toEqual([]);
});

test('010 no identity cannot read a local city or start cloud writes',async({context})=>{
  const {page,writes,ready} = await profiles(context);
  await ready();
  await page.evaluate(()=>{localStorage.identity=' ';});
  await page.reload();
  await page.locator('[data-save-blocked]').waitFor();
  expect(await page.evaluate(()=>!!window.sim)).toBe(false);
  expect(writes).toEqual([]);
});

test('010 unsigned legacy city stays private and intact, verified cloud restores separately',async({browser,context})=>{
  const source = await browser.newContext();
  let raw;
  try {
    const p = await device(source,{},'ru',true);
    raw = await p.evaluate(()=>{
      sim.openCafe('kiosk'); sim.setPrice('americano',190);
      return JSON.stringify(city.serialize());
    });
  } finally { await source.close(); }
  const {page,writes,clouds,change,ready} = await profiles(context,raw);
  await page.locator('[data-legacy-owner]').waitFor();
  expect(await page.evaluate(()=>!!window.sim)).toBe(false);
  expect(writes).toEqual([]);
  await page.locator('[data-separate-game]').click();
  await ready();
  expect(await page.evaluate(()=>sim.cafe.opened)).toBeFalsy();
  clouds.set('B',{save:lz.compressToBase64(raw),savedAt:123});
  await change('B');
  expect((await snapshot(page))[2]).toBe(190);
  expect(await page.evaluate(k=>localStorage.getItem(k),legacyKey)).toBe(raw);
  expect(await page.evaluate(k=>localStorage.getItem(k+':ya-owner:user:B'),legacyKey)).toBe(raw);
});

test('010 backup list requires a current owner even without a visibility event',async({context})=>{
  const {page,writes,ready} = await profiles(context);
  await ready();
  await page.evaluate(k=>{
    sim.openCafe('kiosk');
    localStorage.setItem(k+':ya-owner:user:A:ya-before-reset', JSON.stringify(city.serialize()));
    localStorage.identity='B';
    document.querySelector('[data-backups]').click();
  },legacyKey);
  await page.locator('[data-save-blocked]').waitFor();
  await expect(page.locator('[data-backup]')).toHaveCount(0);
  expect(writes).toEqual([]);
});

async function legacyPair(browser,context,backup=false) {
  const seed = await browser.newContext();
  let old, current;
  try {
    const p = await device(seed,{},'ru',true);
    [old,current] = await p.evaluate(()=>{
      sim.openCafe('kiosk');
      return [220,170].map(price=>{
        sim.setPrice('americano',price);
        return JSON.stringify(city.serialize());
      });
    });
  } finally { await seed.close(); }
  const key = legacyKey+':ya-owner:user:A';
  if (backup) await context.addInitScript(({key,old,origin})=>{
    if (location.origin===origin) localStorage.setItem(key+':ya-before-reset',old);
  },{key,old,origin});
  const profile = await profiles(context,old,{save:lz.compressToBase64(current),savedAt:123});
  await profile.page.locator('[data-legacy-owner]').waitFor();
  return {...profile,old,current,key};
}

test('011 RC2-YA-01 warns before play, isolates old 220, keeps 170 and scopes acknowledgement',async({browser,context})=>{
  const {page,old,ready,writes} = await legacyPair(browser,context);
  await expect(page.locator('[data-backup]')).toHaveCount(0);
  await expect(page.locator('[data-legacy-owner]')).not.toContainText('220');
  expect(await page.evaluate(()=>!!window.sim)).toBe(false);
  await page.locator('[data-separate-game]').click();
  await ready();
  expect((await snapshot(page))[2]).toBe(170);
  await page.reload();
  await ready();
  expect(await page.evaluate(k=>localStorage.getItem(k),legacyKey)).toBe(old);
  expect(writes).toEqual([]);
  await page.evaluate(()=>localStorage.identity='B');
  await page.reload();
  await page.locator('[data-legacy-owner]').waitFor();
  await expect(page.locator('[data-backup]')).toHaveCount(0);
});

test('011 verified profile backup restores after preserving current city, no automatic upload',async({browser,context})=>{
  const {page,old,current,key,ready,writes} = await legacyPair(browser,context,true);
  page.once('dialog',d=>d.accept());
  await Promise.all([page.waitForEvent('framenavigated',f=>f===page.mainFrame()),page.locator('[data-backup]').click()]);
  await ready();
  expect((await snapshot(page))[2]).toBe(220);
  expect(await page.evaluate(k=>localStorage.getItem(k+':ya-damaged:1'),key)).toBe(current);
  expect(await page.evaluate(k=>localStorage.getItem(k),legacyKey)).toBe(old);
  expect(writes).toEqual([]);
});

test('011 backup quota failure keeps both copies',async({browser,context})=>{
  const {page,old,current,key,writes} = await legacyPair(browser,context,true);
  await page.evaluate(()=>{
    const set=Storage.prototype.setItem;
    Storage.prototype.setItem=function(k,v){
      if(k.includes(':ya-damaged:'))throw new DOMException('Full','QuotaExceededError');
      return set.call(this,k,v);
    };
  });
  page.once('dialog',d=>d.accept());
  await page.locator('[data-backup]').click();
  await expect(page.locator('[data-backup]')).toContainText('Замена отменена');
  expect(await page.evaluate(k=>localStorage.getItem(k),key)).toBe(current);
  expect(await page.evaluate(k=>localStorage.getItem(k),legacyKey)).toBe(old);
  expect(writes).toEqual([]);
});

test('011 owner change while notice open invalidates restoration',async({browser,context})=>{
  const {page,current,key,writes} = await legacyPair(browser,context,true);
  await page.evaluate(()=>localStorage.identity='B');
  page.once('dialog',d=>d.accept());
  await page.locator('[data-backup]').click();
  await page.locator('[data-save-blocked]').waitFor();
  expect(await page.evaluate(k=>localStorage.getItem(k),key)).toBe(current);
  expect(writes).toEqual([]);
});

test('012 closed legacy drafts require a matching base, a released lock and a profile backup', async ({browser,context})=>{
  const seed=await browser.newContext();
  let current,first,second;
  try {
    const source=await device(seed,{},'ru',true);
    [current,first,second]=await source.evaluate(()=>{
      sim.openCafe('kiosk');
      return [170,220,230].map(v=>{sim.setPrice('americano',v);return JSON.stringify(city.serialize());});
    });
  } finally {await seed.close();}
  const holder=await context.newPage();
  await holder.route('**/blank',r=>r.fulfill({contentType:'text/html',body:'<html></html>'}));
  await holder.goto(origin+'/blank');
  const prefix=legacyKey+':ya-close:';
  const base={raw:current,date:null,revision:null};
  const entries={
    live:JSON.stringify({raw:first,base,draft:true}),
    damaged:'{',
    stale:JSON.stringify({raw:second,base:{...base,revision:'obsolete'}}),
  };
  await holder.evaluate(({entries,prefix})=>new Promise(ok=>{
    for(const [name,v] of Object.entries(entries))localStorage.setItem(prefix+name,v);
    navigator.locks.request(prefix+'live',()=>new Promise(release=>{window.release=release;ok();}));
  }),{entries,prefix});
  const {page,writes,ready}=await profiles(context,current,{save:lz.compressToBase64(current),savedAt:123});
  await ready();
  expect((await snapshot(page))[2]).toBe(170);
  await holder.evaluate(()=>window.release());
  await page.reload();
  const notice=page.locator('[data-legacy-owner]');
  await notice.waitFor();
  expect(await page.evaluate(()=>!!window.sim)).toBe(false);
  await expect(notice).not.toContainText('220');
  await expect(page.locator('[data-backup]')).toHaveCount(0);
  await page.locator('[data-separate-game]').click();
  await ready();
  const closed=JSON.stringify({raw:second,base,draft:false});
  await holder.evaluate(({prefix,closed,first,second,key})=>{
    localStorage.setItem(prefix+'closed',closed);
    localStorage.setItem(key+':ya-owner:user:A:ya-before-reset',first);
    localStorage.setItem(key+':ya-owner:user:B:ya-before-reset',second);
  },{prefix,closed,first,second,key:legacyKey});
  await page.reload();
  await notice.waitFor();
  await expect(page.locator('[data-backup]')).toHaveCount(1);
  page.once('dialog',d=>d.accept());
  await Promise.all([page.waitForEvent('framenavigated',f=>f===page.mainFrame()),page.locator('[data-backup]').click()]);
  await notice.waitFor();
  expect(await holder.evaluate(k=>localStorage.getItem(k+':ya-owner:user:A'),legacyKey)).toBe(first);
  expect(await holder.evaluate(k=>localStorage.getItem(k+':ya-owner:user:A:ya-damaged:1'),legacyKey)).toBe(current);
  for (const [name,v] of Object.entries({...entries,closed})) {
    expect(await holder.evaluate(k=>localStorage.getItem(k),prefix+name)).toBe(v);
  }
  expect(writes).toEqual([]);
});
