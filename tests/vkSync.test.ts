import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { City } from '../src/sim/city';
import { Simulation } from '../src/sim/simulation';
import { compressToBase64 } from 'lz-string';

const bridge = vi.hoisted(() => ({ send: vi.fn(), subscribe: vi.fn() }));
vi.mock('@vkontakte/vk-bridge', () => ({ default: bridge }));
const remote = new Map<string, string>();
const local = new Map<string, string>();
const json = JSON.stringify(new City(new Simulation(1)).serialize());
const snapshot = { day: 1, at: 100, json };
function seedCloud() {
  remote.set('gdqa_n', '1');
  remote.set('gdqa_0', compressToBase64(json));
  remote.set('gdqa_day', '1');
  remote.set('gdqa_at', '100');
}

beforeEach(() => {
  vi.resetModules();
  vi.stubEnv('VITE_PLATFORM', 'vk');
  vi.stubEnv('VITE_VK_QA', '1');
  vi.stubGlobal('window', new EventTarget());
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => local.get(key) ?? null,
    setItem: (key: string, value: string) => local.set(key, value),
    removeItem: (key: string) => local.delete(key),
  });
  local.clear();
  remote.clear();
  bridge.send.mockReset().mockImplementation(async (op, args) => {
    if (op === 'VKWebAppStorageGet') return { keys: args.keys.map((key: string) => ({ key, value: remote.get(key) ?? '' })) };
    if (op === 'VKWebAppStorageSet') remote.set(args.key, args.value);
    return {};
  });
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe('VK manual sync', () => {
  it('подтверждает ручную запись только после чтения в QA', async () => {
    const p = await import('../src/game/platform');
    await p.initPlatform();
    expect(await p.uploadVkSnapshot(json, 1)).toBe(true);
    expect(p.vkStatus()).toBe('synced');
    expect([...remote.keys()].every(k => k.startsWith('gdqa_'))).toBe(true);
    expect(bridge.send.mock.calls.at(-1)?.[0]).toBe('VKWebAppStorageGet');
  });
  it('блокирует чужую запись того же дня и сохраняет локальную копию до замены', async () => {
    const p = await import('../src/game/platform');
    await p.initPlatform();
    seedCloud();
    expect(await p.uploadVkSnapshot(json, 1)).toBe(false);
    expect(p.vkStatus()).toBe('conflict');
    expect(await p.readVkConflict()).toEqual(snapshot);
    expect(bridge.send.mock.calls.some(([op]) => op === 'VKWebAppStorageSet')).toBe(false);
    const sync = await import('../src/game/vkSync');
    expect(() => sync.installSnapshot({ ...snapshot, day: 2 }, 'original')).toThrow();
    expect(local.has('gorod-dela:vkqa:save')).toBe(false);
    expect(sync.checkSnapshot(snapshot)).toMatch(/\d\u00a0₽$/);
    sync.installSnapshot(snapshot, 'original');
    expect(local.get('gorod-dela:vkqa:save:before-vk-load')).toBe('original');
    expect(local.get('gorod-dela:vkqa:save')).toBe(json);
    expect(local.has(p.VK_CONFLICT_KEY)).toBe(false);
  });
  it('не затирает несогласованные изменения при повторном входе', async () => {
    const p = await import('../src/game/platform');
    local.set(p.VK_CONFLICT_KEY, '1');
    seedCloud();
    await p.initPlatform();
    expect(p.takeCloudSave()).toBeNull();
    expect(await p.uploadVkSnapshot(json, 1)).toBe(false);
    expect(remote.get('gdqa_at')).toBe('100');
  });
  it('не подтверждает запись при сбое Bridge', async () => {
    const p = await import('../src/game/platform');
    await p.initPlatform();
    bridge.send.mockRejectedValueOnce(new Error('offline'));
    expect(await p.uploadVkSnapshot(json, 1)).toBe(false);
    expect(p.vkStatus()).toBe('failed');
  });
});
