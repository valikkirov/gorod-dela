import { test, expect } from '@playwright/test';
import lz from 'lz-string';

const web = 'http://127.0.0.1:4187';
const vk = 'http://127.0.0.1:4188';
const cityPrice = raw => JSON.parse(raw).main.cafe.menu.find(i => i.id === 'americano').price;
let initial;
async function fixture(browser) {
  if (initial) return initial;
  const page = await browser.newPage({serviceWorkers:'block'});
  try {
    await page.route('**/*', r => new URL(r.request().url()).origin === web ? r.continue() : r.abort());
    await page.goto(web + '/?seed=42&season=off');
    await page.waitForFunction(() => window.sim && window.city);
    initial = await page.evaluate(() => {
      if (!window.sim.openCafe('kiosk')) throw Error('Synthetic kiosk failed');
      window.sim.setPrice('americano',170);
      return JSON.stringify(window.city.serialize());
    });
    expect(cityPrice(initial)).toBe(170);
    return initial;
  } finally { await page.close(); }
}

for (const platform of ['Web','VK']) test.describe(platform + ' writer safety', () => {
  const site = platform === 'Web' ? web : vk;
  const key = platform === 'Web' ? 'gorod-dela:save:web-test' : 'gorod-dela:vkqa:save:vk-42';
  test.use({viewport:{width:390,height:844},hasTouch:true,isMobile:true});
  async function profile(context, mode) {
    const raw = await fixture(context.browser());
    let remote = {save:lz.compressToBase64(raw),savedAt:123,day:1};
    const writes = [];
    await context.route('**/*', async r => {
      const req = r.request(), url = new URL(req.url());
      if (url.origin === site) return r.continue();
      if (site === web && url.searchParams.get('action') === 'save') {
        if (req.method() === 'PUT') {
          remote = req.postDataJSON();
          writes.push(cityPrice(lz.decompressFromBase64(remote.save)));
        }
        return r.fulfill({json:req.method()==='GET'?remote:{ok:true}});
      }
      return r.abort();
    });
    await context.addInitScript(({key,raw,mode,account}) => {
      if (!localStorage.getItem('prepared')) {
        localStorage.setItem(key,raw);
        localStorage.setItem('prepared','1');
        if (account) localStorage.setItem('gorod-dela:account',JSON.stringify({name:'Test',token:'eyJhIjoidGVzdCJ9.synthetic'}));
      }
      if (mode==='no-lock') Object.defineProperty(navigator,'locks',{value:undefined});
      if (account) return;
      window.AndroidBridge = {};
      for (const method of ['VKWebAppGetUserInfo','VKWebAppInit','VKWebAppStorageGet','VKWebAppStorageSet']) {
        window.AndroidBridge[method] = str => {
          const {request_id} = JSON.parse(str);
          const ok = method === 'VKWebAppInit' || method === 'VKWebAppGetUserInfo';
          window.dispatchEvent(new CustomEvent('VKWebAppEvent',{detail:{
            type:method+(ok?'Result':'Failed'),
            data:{request_id,...(ok?{result:true,id:42}:{error_type:'client_error',error_data:{error_code:23}})},
          }}));
        };
      }
    },{key,raw,mode,account:site===web});
    const tab = async () => {
      const page = await context.newPage();
      await page.goto(site + '/?season=off');
      if (mode==='no-lock') await page.locator('[data-save-blocked]').waitFor();
      else await page.waitForFunction(()=>window.sim?.cafe?.opened);
      return page;
    };
    return {tab, writes};
  }

  test('016 damaged close records never block the verified city, including full quarantine', async ({context}) => {
    const {tab,writes} = await profile(context,'normal');
    const page = await tab();
    const records = await page.evaluate(k => {
      const head = localStorage.getItem(k+':committed-v1');
      const bad = JSON.stringify({revision:JSON.parse(head).revision,raw:'broken'});
      localStorage.setItem(k+':closing:a','{"revision":');
      localStorage.setItem(k+':closing:b',bad);
      return {head,bad};
    },key);
    await page.addInitScript(k => {
      const set = Storage.prototype.setItem;
      Storage.prototype.setItem = function(name,value) {
        if (name===k+':invalid-close:b') throw new DOMException('Full','QuotaExceededError');
        return set.call(this,name,value);
      };
    },key);
    for (let i=0;i<2;i++) {
      await page.reload();
      await page.waitForFunction(()=>window.sim || document.querySelector('[data-save-blocked]'));
      await expect(page.locator('[data-save-blocked]')).toHaveCount(0);
      expect(await page.evaluate(k=>[
        window.sim.cafe.item('americano').price,localStorage.getItem(k+':committed-v1'),
        localStorage.getItem(k+':closing:a'),localStorage.getItem(k+':invalid-close:a'),
        localStorage.getItem(k+':closing:b'),localStorage.getItem(k+':invalid-close:b')
      ],key)).toEqual([170,records.head,null,'{"revision":',records.bad,null]);
    }
    await page.close();
    const fresh = await tab();
    expect(await fresh.evaluate(k=>[localStorage.getItem(k+':closing:b'),
      localStorage.getItem(k+':invalid-close:b')],key)).toEqual([null,records.bad]);
    expect(writes).toEqual([]);
  });

  if (platform === 'VK') for (const abort of [true,false]) {
    test('014 price publication at IDB boundary · abort=' + abort, async ({context}) => {
      const {tab,writes} = await profile(context,'normal');
      const p = await tab();
      const observed = await p.evaluate(async ({key,abort}) => {
        const price = () => JSON.parse(localStorage.getItem(key)).main.cafe.menu.find(i=>i.id==='americano').price;
        const put = IDBObjectStore.prototype.put;
        const before = localStorage.getItem(key+':savedAt');
        const result = new Promise(resolve => {
          IDBObjectStore.prototype.put = function(value,k) {
            const req = put.call(this,value,k);
            if (k === key && value.raw && JSON.parse(value.raw).main.cafe.menu.find(i=>i.id==='americano').price === 200) {
              const snapshot = { price:price(), oldDate:before === localStorage.getItem(key+':savedAt') };
              this.transaction.addEventListener(abort?'abort':'complete',()=>resolve(snapshot));
              if (abort) this.transaction.abort();
            }
            return req;
          };
        });
        window.sim.setPrice('americano',200);
        window.dispatchEvent(new Event('pagehide'));
        return result;
      },{key,abort});
      if (abort) await p.locator('[data-save-blocked]').waitFor();
      else await p.waitForFunction(k=>JSON.parse(localStorage.getItem(k)).main.cafe.menu.find(i=>i.id==='americano').price===200,key);
      await p.close();
      const again = await tab();
      expect(await again.evaluate(()=>window.sim.cafe.item('americano').price)).toBe(abort?170:200);
      expect(writes).toEqual([]);
      expect(observed).toEqual({price:170,oldDate:true});
    });
  }

  if (platform === 'VK') test('014 confirmed IDB survives interrupted mirror and retains the old mirror', async ({context}) => {
    const {tab} = await profile(context,'normal');
    const page = await tab();
    const stamp = await page.evaluate(k=>localStorage.getItem(k+':savedAt'),key);
    await page.evaluate(k => {
      const set = Storage.prototype.setItem;
      Storage.prototype.setItem = function(name,value) {
        if (name === k) throw new DOMException('Mirror unavailable','QuotaExceededError');
        return set.call(this,name,value);
      };
      window.sim.setPrice('americano',200);
      window.dispatchEvent(new Event('pagehide'));
    },key);
    await page.locator('[data-save-blocked]').waitFor();
    expect(cityPrice(await page.evaluate(k=>localStorage.getItem(k),key))).toBe(170);
    expect(await page.evaluate(k=>localStorage.getItem(k+':savedAt'),key)).toBe(stamp);
    await page.close();
    const next = await tab();
    expect(await next.evaluate(()=>window.sim.cafe.item('americano').price)).toBe(200);
    expect(await next.evaluate(([k,old])=>Object.keys(localStorage).some(id=>id.startsWith(k+':displaced:')&&localStorage.getItem(id)===old),[key,initial])).toBe(true);
  });

  test('two tabs, stale pagehide, legacy overwrite, reload', async ({context}) => {
    const {tab,writes} = await profile(context,'normal');
    const a=await tab(), b=await tab();
    await b.evaluate(() => {
      window.sim.setPrice('americano',200);
      window.dispatchEvent(new Event('pagehide'));
    });
    await a.waitForFunction(k => JSON.parse(localStorage.getItem(k)).main.cafe.menu.find(i=>i.id==='americano').price===200,key);
    if (site === web) await expect.poll(()=>writes).toEqual([200]);
    await b.close();
    await a.evaluate(()=>window.dispatchEvent(new Event('pagehide')));
    await a.locator('[data-save-blocked]').waitFor();
    expect(cityPrice(await a.evaluate(k=>localStorage.getItem(k),key))).toBe(200);
    await a.evaluate(([k,old])=>localStorage.setItem(k,old),[key,initial]);
    await Promise.all([a.waitForEvent('framenavigated', f=>f===a.mainFrame()),a.locator('[data-save-blocked] button').click()]);
    await a.waitForFunction(()=>window.sim?.cafe?.opened);
    expect(await a.evaluate(()=>window.sim.cafe.item('americano').price)).toBe(200);
    expect(await a.evaluate(([k,old])=>Object.keys(localStorage).some(id=>id.startsWith(k+':displaced:')&&localStorage.getItem(id)===old),[key,initial])).toBe(true);
    expect(writes).toEqual(site===web?[200]:[]);
  });

  test('missing Web Locks disables all saves',async ({context})=>{
    const {tab,writes}=await profile(context,'no-lock');
    const p=await tab();
    expect(await p.evaluate(k=>localStorage.getItem(k),key)).toBe(initial);
    expect(await p.evaluate(k=>localStorage.getItem(k+':committed-v1'),key)).toBeNull();
    expect(writes).toEqual([]);
  });

  test('quota on final commit preserves local data and blocks upload',async ({context})=>{
    const {tab,writes}=await profile(context,'normal');
    const p=await tab();
    const before = await p.evaluate(k=>localStorage.getItem(k+':committed-v1'),key);
    await p.evaluate(k=>{
      const set=Storage.prototype.setItem;
      Storage.prototype.setItem=function(name,v){
        if(name===k+':committed-v1')throw new DOMException('Full','QuotaExceededError');
        return set.call(this,name,v);
      };
      window.sim.setPrice('americano',200);
      window.dispatchEvent(new Event('pagehide'));
    },key);
    await p.locator('[data-save-blocked]').waitFor();
    expect(await p.evaluate(k=>localStorage.getItem(k+':committed-v1'),key)).toBe(before);
    expect(await p.evaluate(k=>localStorage.getItem(k),key)).toBe(initial);
    expect(writes).toEqual([]);
  });
});

test('008 Web guest cannot inherit an unclaimed city or upload it silently',async ({context,browser})=>{
  const old=await fixture(browser);
  const key='gorod-dela:save';
  const requests=[];
  await context.route('**/*',r=>{
    if(new URL(r.request().url()).origin===web)return r.continue();
    if(r.request().method()==='PUT')requests.push(r.request().url());
    return r.abort();
  });
  await context.addInitScript(({key,old})=>localStorage.setItem(key,old),{key,old});
  const page=await context.newPage();
  let prompted=false;
  page.on('dialog',async d=>{prompted=true;await d.dismiss();});
  await page.goto(web+'/?season=off');
  await page.waitForFunction(()=>window.sim);
  expect(prompted).toBe(true);
  expect(await page.evaluate(()=>window.sim.cafe.opened)).toBe(false);
  expect(await page.evaluate(k=>localStorage.getItem(k),key)).toBe(old);
  expect(requests).toEqual([]);
});
