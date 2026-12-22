import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { City } from '../src/sim/city';
import { Simulation } from '../src/sim/simulation';
import { compressToBase64 } from 'lz-string';

const local = new Map<string, string>();
const remote = new Map<string, string>();
const bridge = vi.hoisted(() => ({ send: vi.fn(), subscribe: vi.fn() }));
vi.mock('@vkontakte/vk-bridge', () => ({ default: bridge }));

function city(seed = 42) {
  const c = new City(new Simulation(seed));
  c.main.openCafe('cafe');
  c.openDistrict().openCafe('bistro');
  c.openBakery();
  return c;
}
const json = JSON.stringify(city().serialize());
const damaged = (mutate: (d: any) => void) => {
  const d = JSON.parse(json);
  mutate(d);
  return JSON.stringify(d);
};
const writes = () => bridge.send.mock.calls.filter(([name]) => name === 'VKWebAppStorageSet');
function seedCloud(raw: string) {
  const compressed = compressToBase64(raw);
  const parts = compressed.match(/.{1,4000}/g)!;
  remote.set('gdqa_n', String(parts.length));
  remote.set('gdqa_at', '100');
  remote.set('gdqa_day', '1');
  parts.forEach((p, i) => remote.set('gdqa_' + i, p));
}
beforeEach(() => {
  vi.resetModules();
  vi.stubEnv('VITE_PLATFORM', 'vk');
  vi.stubEnv('VITE_VK_QA', '1');
  vi.stubGlobal('window', new EventTarget());
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => local.get(k) ?? null,
    setItem: (k: string, v: string) => local.set(k, v),
    removeItem: (k: string) => local.delete(k),
  });
  local.clear(); remote.clear();
  bridge.send.mockReset().mockImplementation(async (op, args) => {
    if (op === 'VKWebAppStorageGet') return { keys: args.keys.map((key: string) => ({ key, value: remote.get(key) ?? '' })) };
    if (op === 'VKWebAppStorageSet') remote.set(args.key, args.value);
    return {};
  });
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe('atomic city snapshot', () => {
  it.each([
    (d: any) => d.city = 9,
    (d: any) => d.branch.version = 1,
    (d: any) => d.extras[0].version = 1,
    (d: any) => d.extras[0] = null,
    (d: any) => d.branch.seed += 1,
    (d: any) => d.branch.time += 1,
    (d: any) => d.extras[0].cash += 1,
    (d: any) => d.main.time = null,
    (d: any) => d.main.seed = '42',
    (d: any) => d.extras[0].cafe.stock.batches.beans = [{qty:-1, lastDay:null, unitPaid:20}],
  ])('rejects the complete snapshot when any required invariant fails', mutate => {
    expect(City.restore(JSON.parse(damaged(mutate)))).toBeNull();
  });
  it('preserves all three points and accepts supported legacy optional fields', () => {
    expect(City.restore(JSON.parse(json))?.points.length).toBe(3);
    const d = JSON.parse(json);
    delete d.extras; delete d.friends; delete d.carry;
    expect(City.restore(d)?.points.length).toBe(2);
    expect(City.restore(d.main)?.points.length).toBe(1);
  });
});

describe('write guard and explicit recovery', () => {
  it('protects corrupt local bytes even when a whole cloud copy exists; recovery backs up first, cloud stays locked', async () => {
    const p = await import('../src/game/platform');
    const save = await import('../src/game/save');
    const raw = damaged(d => d.extras[0].version = 1);
    local.set(save.KEY, raw);
    seedCloud(json);
    await p.initPlatform();
    const loaded = save.loadGame()!;
    expect(loaded.points.length).toBe(3);
    save.saveGame(loaded, save.KEY, true);
    expect(local.get(save.KEY)).toBe(raw);
    expect(await p.uploadVkSnapshot(json, 1)).toBe(false);
    expect(await save.clearSave()).toBe(false);
    expect(writes()).toHaveLength(0);
    expect(save.recoverLocalSave()).toBe(true);
    expect(local.get(save.KEY)).toBe(json);
    expect([...local.entries()].some(([k,v]) => k.includes(':integrity-backup:') && v === raw)).toBe(true);
    loaded.main.setPrice('americano', 180);
    save.saveGame(loaded, save.KEY, true);
    expect(JSON.parse(local.get(save.KEY)!).main.cafe.menu.find((m: any) => m.id === 'americano').price).toBe(180);
    expect(writes()).toHaveLength(0);
  });
  it('does not replace local bytes when backup cannot be written', async () => {
    const p = await import('../src/game/platform');
    const save = await import('../src/game/save');
    const raw = '{"broken":';
    local.set(save.KEY, raw);
    seedCloud(json);
    await p.initPlatform();
    expect(save.loadGame()?.points.length).toBe(3);
    vi.spyOn(localStorage, 'setItem').mockImplementation(() => { throw new Error('quota'); });
    expect(save.recoverLocalSave()).toBe(false);
    expect(await save.importSave(new File([JSON.stringify({tag:'gorod-dela-save', data:JSON.parse(json)})], 'qa.json'))).not.toBeNull();
    expect(local.get(save.KEY)).toBe(raw);
    expect(writes()).toHaveLength(0);
  });
  it('does not overwrite a corrupt key introduced while the game is open', async () => {
    const p = await import('../src/game/platform');
    const save = await import('../src/game/save');
    await p.initPlatform();
    save.loadGame();
    local.set(save.KEY, 'broken after startup');
    save.saveGame(city(), save.KEY, true);
    expect(local.get(save.KEY)).toBe('broken after startup');
    expect(await p.uploadVkSnapshot(json, 1)).toBe(false);
    expect(writes()).toHaveLength(0);
  });
  it('rejects malformed imports without throwing and backs up the original on valid import', async () => {
    const save = await import('../src/game/save');
    local.set(save.KEY, 'broken original');
    const file = (data: unknown) => new File([JSON.stringify(data)], 'qa.json');
    expect(await save.importSave(file(null))).not.toBeNull();
    expect(await save.importSave(file({tag:'gorod-dela-save',data:JSON.parse(damaged(d=>d.branch.version=99))}))).not.toBeNull();
    expect(local.get(save.KEY)).toBe('broken original');
    expect(await save.importSave(file({tag:'gorod-dela-save',data:JSON.parse(json)}))).toBeNull();
    expect([...local.entries()].some(([k,v])=>k.includes(':integrity-backup:') && v === 'broken original')).toBe(true);
  });
});

describe('Yandex SDK synthetic transport', () => {
  async function yandex(getData: () => Promise<Record<string, unknown>>) {
    vi.stubEnv('VITE_PLATFORM', 'yandex');
    const setData = vi.fn().mockResolvedValue(undefined);
    Object.assign(window, { YaGames: { init: async () => ({
      features: {}, on: () => {}, getPlayer: async () => ({ getData, setData }),
    }) } });
    vi.stubGlobal('document', {
      createElement: () => ({}),
      head: { append: (script: { onload: () => void }) => script.onload() },
    });
    const p = await import('../src/game/platform');
    const save = await import('../src/game/save');
    return { p, save, setData };
  }
  it('does not replace corrupt cloud data even when its timestamp is older', async () => {
    const { p, save, setData } = await yandex(async () => ({save:compressToBase64(damaged(d=>d.extras[0].version=99)), savedAt:1}));
    local.set(save.KEY,json);
    local.set('gorod-dela:savedAt','100');
    await p.initPlatform();
    const loaded = save.loadGame()!;
    expect(loaded.points.length).toBe(3);
    save.saveGame(loaded, save.KEY, true);
    expect(local.get(save.KEY)).toBe(json);
    expect(await save.clearSave()).toBe(false);
    expect(setData).not.toHaveBeenCalled();
    expect(save.recoverLocalSave()).toBe(true);
    save.saveGame(loaded, save.KEY, true);
    expect(setData).not.toHaveBeenCalled();
  });
  it('read failure allows local play but never writes or clears unknown cloud', async () => {
    const { p, save, setData } = await yandex(async () => { throw new Error('503'); });
    local.set(save.KEY,json);
    await p.initPlatform();
    const loaded = save.loadGame()!;
    loaded.main.setPrice('americano',190);
    save.saveGame(loaded, save.KEY, true);
    expect(JSON.parse(local.get(save.KEY)!).main.cafe.menu.find((m:any)=>m.id==='americano').price).toBe(190);
    expect(await save.clearSave()).toBe(false);
    expect(setData).not.toHaveBeenCalled();
  });
  it('verified intact cloud restores three points and permits normal saving', async () => {
    const { p, save, setData } = await yandex(async () => ({save:compressToBase64(json),savedAt:100}));
    await p.initPlatform();
    const loaded = save.loadGame()!;
    expect(loaded.points.length).toBe(3);
    save.saveGame(loaded, save.KEY, true);
    expect(setData).toHaveBeenCalledTimes(1);
  });
});

describe('account API: absence is not a read failure', () => {
  async function setup(status: number, body: unknown) {
    vi.stubEnv('VITE_PLATFORM', 'web');
    vi.stubEnv('VITE_ACCOUNT_API', 'https://example.invalid/account');
    vi.stubGlobal('location', {hash:'',pathname:'/',search:''});
    local.set('gorod-dela:account', JSON.stringify({token:'synthetic',name:'QA'}));
    const fetch = vi.fn(async (_url: string, init?: RequestInit) =>
      new Response(JSON.stringify(init?.method === 'GET' ? body : {ok:true}), {status:init?.method === 'GET' ? status : 200}));
    vi.stubGlobal('fetch', fetch);
    const p = await import('../src/game/platform');
    const save = await import('../src/game/save');
    await p.initPlatform();
    save.loadGame();
    save.saveGame(city(), save.KEY, true);
    return fetch.mock.calls.map(([,options])=>options?.method);
  }
  it('permits creation after explicit 404 none', async () => {
    expect(await setup(404,{error:'none'})).toContain('PUT');
  });
  it('blocks writes on 503', async () => {
    expect(await setup(503,{error:'unavailable'})).toEqual(['GET']);
  });
  it('does not confuse an unrelated 404 with an empty save', async () => {
    expect(await setup(404,{error:'unknown'})).toEqual(['GET']);
  });
});
