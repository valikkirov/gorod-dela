import { afterEach, expect, it, vi } from 'vitest';

const { reset, record } = vi.hoisted(() => ({
  reset: vi.fn(async () => true),
  record: vi.fn(async () => true),
}));
vi.mock('../src/game/platform', () => ({
  IS_PORTAL: true, PLATFORM: 'yandex', clearCloud: reset, yandexSync: () => ({ record }),
}));

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

async function session() {
  vi.resetModules();
  const { City } = await import('../src/sim/city');
  const { Simulation } = await import('../src/sim/simulation');
  const api = await import('../src/game/save');
  const { saveSlot } = await import('../src/game/saveSlot');
  const city = new City(new Simulation(42));
  city.main.openCafe('kiosk');
  city.main.setPrice('americano',170);
  const old = JSON.stringify(city.serialize());
  const key = api.KEY;
  const data = new Map([[key,old],[key+':ya-local-date','123']]);
  const storage = {
    getItem: (k:string) => data.get(k) ?? null,
    setItem: (k:string,v:string) => data.set(k,v),
    removeItem: (k:string) => data.delete(k),
  };
  vi.stubGlobal('localStorage',storage);
  vi.stubGlobal('navigator',{ locks: { request: (_:string, _options:unknown, work:()=>Promise<boolean>) => work() } });
  vi.stubGlobal('window',new EventTarget());
  vi.stubGlobal('document',Object.assign(new EventTarget(),{hidden:true,querySelector:()=>true}));
  const slot = saveSlot(key);
  expect(await slot.open(async () => true)).toBe(true);
  return {api,city,key,data,storage,old};
}

for (const path of ['manual','interval','pause','pagehide','visibilitychange','reset','import']) {
  it('blocks stale ' + path + ' before any local or SDK mutation', async () => {
    const {api,city,key,data,old} = await session();
    vi.useFakeTimers();
    const pause = api.autosave(city,key,true);
    const fresh = JSON.parse(old);
    fresh.main.cash++;
    const other = JSON.stringify(fresh);
    data.set(key,other);
    if (path === 'reset') expect(await api.clearSave()).toBe(false);
    if (path === 'manual') expect(await api.saveGame(city)).toBe(false);
    if (path === 'interval') await vi.advanceTimersByTimeAsync(5000);
    if (path === 'pause') pause();
    if (path === 'pagehide') window.dispatchEvent(new Event('pagehide'));
    if (path === 'visibilitychange') document.dispatchEvent(new Event('visibilitychange'));
    if (path === 'import') {
      const file = new File([JSON.stringify({tag:'gorod-dela-save',data:JSON.parse(old)})],'game.json');
      expect(await api.importSave(file)).toBeTruthy();
    }
    await vi.advanceTimersByTimeAsync(0);
    expect(data.get(key)).toBe(other);
    expect(data.get(key+':ya-local-date')).toBe('123');
    expect(reset).not.toHaveBeenCalled();
    expect(record).not.toHaveBeenCalled();
  });
}

for (const fault of ['quota','drop','date']) {
  it('does not send an uncommitted snapshot to SDK on '+fault, async () => {
    const {api,city,key,data,storage,old} = await session();
    const put = storage.setItem;
    storage.setItem = (k,v) => {
      if (fault==='drop' && k===key) return data;
      if ((fault==='quota' && k===key) || (fault==='date' && k.endsWith(':ya-local-date'))) throw Error('full');
      return put(k,v);
    };
    city.main.setPrice('americano',200);
    expect(await api.saveGame(city,key,true)).toBe(false);
    expect(data.get(key)).toBe(old);
    expect(data.get(key+':ya-local-date')).toBe('123');
    expect(record).not.toHaveBeenCalled();
  });
}
