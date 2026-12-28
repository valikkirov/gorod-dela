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

describe('VK-06 · перенос между устройствами', () => {
  const key = 'gorod-dela:vkqa:save';
  const build = (minute: number, cash: number) => {
    const city = JSON.parse(json);
    Object.assign(city.main, { day: 19, time: 18 * 1440 + minute, cash });
    return JSON.stringify(city);
  };
  const pc = build(515, 339338);
  const mobile = build(496, 338698);
  function seed(data: string, at: number) {
    remote.set('gdqa_n', '1');
    remote.set('gdqa_0', compressToBase64(data));
    remote.set('gdqa_day', '19');
    remote.set('gdqa_at', String(at));
  }
  it('поздняя запись 08:16 не подменяет локальные 08:35', async () => {
    const p = await import('../src/game/platform');
    local.set(key, pc);
    local.set('gorod-dela:vkqa:savedAt', '100');
    seed(mobile, 200);
    await p.initPlatform();
    expect(p.takeCloudSave()).toBeNull();
    expect(local.get(key + ':before-vk-upload')).toBe(mobile);
    expect(await p.uploadVkSnapshot(pc, 19)).toBe(true);
    expect(p.lastVkSync()?.cash).toBe(339338);
  });
  it('восстанавливает 08:35 даже при более поздней локальной записи 08:16', async () => {
    const p = await import('../src/game/platform');
    local.set(key, mobile);
    local.set('gorod-dela:vkqa:savedAt', '300');
    seed(pc, 200);
    await p.initPlatform();
    expect(p.takeCloudSave()).toBe(pc);
    expect(local.get(key + ':before-vk-load')).toBe(mobile);
    expect(await p.uploadVkSnapshot(mobile, 19)).toBe(false);
    expect(p.vkStatus()).toBe('conflict');
    expect(remote.get('gdqa_0')).toBe(compressToBase64(pc));
  });
  it('выявляет чужую запись с совпавшей меткой перед отправкой', async () => {
    const p = await import('../src/game/platform');
    seed(mobile, 200);
    await p.initPlatform();
    seed(pc, 200);
    expect(await p.uploadVkSnapshot(mobile, 19)).toBe(false);
    expect(p.vkStatus()).toBe('conflict');
    expect(bridge.send.mock.calls.some(([op]) => op === 'VKWebAppStorageSet')).toBe(false);
  });
  it('предлагает выбор на паузе, не заменяет изменившееся облако без нового сравнения', async () => {
    const p = await import('../src/game/platform');
    const alternative = build(515, 339300);
    local.set(key, pc);
    seed(alternative, 200);
    await p.initPlatform();
    expect(p.vkStatus()).toBe('conflict');
    const review = await p.readVkConflict();
    seed(alternative, 201);
    expect(await p.keepVkLocal(review, pc)).toBe(false);
    expect(await p.keepVkLocal(await p.readVkConflict(), pc)).toBe(true);
    expect(local.get(key + ':before-vk-upload')).toBe(alternative);
    expect(local.has(p.VK_CONFLICT_KEY)).toBe(false);
  });
  it('008 does not reuse a receipt from a different autosave while a manual snapshot waits',async () => {
    const p = await import('../src/game/platform');
    await p.initPlatform();
    expect(await p.uploadVkSnapshot(pc,19)).toBe(true);
    const next = build(517,340000);
    const end = p.requestVkConfirmation(next);
    expect(p.vkStatus()).toBe('ready');
    await p.savedLocally(pc,true,19,true);
    expect(p.vkStatus()).toBe('ready');
    expect(await p.uploadVkSnapshot(next,19)).toBe(true);
    expect(p.vkStatus()).toBe('synced');
    expect(p.lastVkSync()?.cash).toBe(340000);
    end();
  });
  it('пауза и уход в фон не дублируют отправку, подтверждение привязано к снимку', async () => {
    const p = await import('../src/game/platform');
    await p.initPlatform();
    p.savedLocally(pc, true, 19);
    p.savedLocally(pc, true, 19);
    expect(await p.uploadVkSnapshot(pc, 19)).toBe(true);
    expect(bridge.send.mock.calls.filter(([op, args]) => op === 'VKWebAppStorageSet' && args.key === 'gdqa_at')).toHaveLength(1);
    expect(p.lastVkSync()?.time).toBe(18 * 1440 + 515);
    p.savedLocally(build(517, 340000), false, 19);
    expect(p.vkStatus()).toBe('ready');
    expect(p.lastVkSync()?.cash).toBe(339338);
  });
});

it('не записывает повреждённое облако поверх локальной игры', async () => {
  const p = await import('../src/game/platform');
  seedCloud();
  remote.set('gdqa_day', '19');
  await p.initPlatform();
  expect(p.vkStatus()).toBe('failed');
  expect(p.takeCloudSave()).toBeNull();
  expect(await p.uploadVkSnapshot(json, 1)).toBe(false);
  expect(remote.get('gdqa_at')).toBe('100');
});

it('не начинает замену, если не удалось записать резервную копию', async () => {
  const p = await import('../src/game/platform');
  seedCloud();
  const data = JSON.parse(json);
  data.main.time += 10;
  local.set('gorod-dela:vkqa:save', JSON.stringify(data));
  vi.spyOn(localStorage, 'setItem').mockImplementation(() => { throw new Error('quota'); });
  await p.initPlatform();
  expect(p.vkStatus()).toBe('failed');
  expect(p.takeCloudSave()).toBeNull();
  expect(remote.get('gdqa_at')).toBe('100');
});

describe('VK · подтверждённый перезапуск', () => {
  const key = 'gorod-dela:vkqa:save';
  async function setup() {
    seedCloud();
    local.set(key, json);
    const platform = await import('../src/game/platform');
    await platform.initPlatform();
    const { clearSave } = await import('../src/game/save');
    return { clearSave, platform };
  }

  it('ждёт медленную запись, проверяет метаданные и блокирует повторное действие', async () => {
    const { clearSave, platform } = await setup();
    const send = bridge.send.getMockImplementation()!;
    let resume!: () => void;
    const gate = new Promise<void>(resolve => { resume = resolve; });
    bridge.send.mockImplementation(async (op, args) => {
      if (op === 'VKWebAppStorageSet') await gate;
      return send(op, args);
    });
    const pending = clearSave();
    expect(await clearSave()).toBe(false);
    expect(local.get(key)).toBe(json);
    platform.savedLocally(json, true, 1);
    resume();
    expect(await pending).toBe(true);
    expect(remote.get('gdqa_n')).toBe('0');
    expect(remote.get('gdqa_day')).toBe('0');
    expect(remote.get('gdqa_0')).toBe('');
    expect(bridge.send.mock.calls.at(-1)?.[0]).toBe('VKWebAppStorageGet');
    expect(local.has(key)).toBe(false);
    vi.resetModules();
    const next = await import('../src/game/platform');
    await next.initPlatform();
    expect(next.takeCloudSave()).toBeNull();
    const fresh = JSON.stringify({ ...JSON.parse(json), runId: next.newVkRunId() });
    expect(await next.uploadVkSnapshot(fresh, 1)).toBe(true);
  });

  it('сохраняет локальную игру при конфликте с другим устройством', async () => {
    const { clearSave, platform } = await setup();
    remote.set('gdqa_at', '200');
    expect(await clearSave()).toBe(false);
    expect(platform.vkStatus()).toBe('conflict');
    expect(local.get(key)).toBe(json);
    expect(bridge.send.mock.calls.some(([op]) => op === 'VKWebAppStorageSet')).toBe(false);
  });

  it('не считает ответ StorageSet доказательством очистки', async () => {
    const { clearSave, platform } = await setup();
    const send = bridge.send.getMockImplementation()!;
    bridge.send.mockImplementation(async (op, args) => op === 'VKWebAppStorageSet' ? {} : send(op, args));
    expect(await clearSave()).toBe(false);
    expect(platform.vkStatus()).toBe('failed');
    expect(local.get(key)).toBe(json);
  });

  it('при зависшем чтении оставляет локальный город и не запускает позднее удаление', async () => {
    const { clearSave, platform } = await setup();
    vi.useFakeTimers();
    try {
      let resume!: () => void;
      const send = bridge.send.getMockImplementation()!;
      bridge.send.mockImplementationOnce(async (op, args) => {
        await new Promise<void>(resolve => { resume = resolve; });
        return send(op, args);
      });
      const pending = clearSave();
      await vi.advanceTimersByTimeAsync(15001);
      expect(await pending).toBe(false);
      expect(platform.vkStatus()).toBe('failed');
      resume();
      await vi.advanceTimersByTimeAsync(1);
      expect(local.get(key)).toBe(json);
      expect(bridge.send.mock.calls.some(([op]) => op === 'VKWebAppStorageSet')).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('VK · разные партии одного города', () => {
  const key = 'gorod-dela:vkqa:save';
  const withId = (runId: string) => JSON.stringify({ ...JSON.parse(json), runId });
  function emptyReset() {
    remote.set('gdqa_n', '0');
    remote.set('gdqa_day', '0');
    remote.set('gdqa_at', '500');
  }

  it('сохраняет метку при загрузке, не добавляет её старому городу', () => {
    expect(City.restore(JSON.parse(withId('vk_0_first')))?.serialize().runId).toBe('vk_0_first');
    expect(City.restore(JSON.parse(json))?.serialize()).not.toHaveProperty('runId');
  });

  it.each([json, withId('vk_0_old'), withId('vk_499_old')])('защищает пустое облако сразу после сброса %#', async old => {
    emptyReset();
    local.set(key, old);
    const p = await import('../src/game/platform');
    await p.initPlatform();
    expect(p.vkStatus()).toBe('conflict');
    expect(await p.uploadVkSnapshot(old, 1)).toBe(false);
    expect(local.get(key)).toBe(old);
    expect(bridge.send.mock.calls.some(([op]) => op === 'VKWebAppStorageSet')).toBe(false);
  });

  it('позволяет продолжить новую партию до первой успешной записи', async () => {
    emptyReset();
    const fresh = withId('vk_500_new');
    local.set(key, fresh);
    const p = await import('../src/game/platform');
    await p.initPlatform();
    expect(await p.uploadVkSnapshot(fresh, 1)).toBe(true);
    expect(remote.get('gdqa_day')).toBe('1');
  });

  it('повторно проверяет партию перед записью из меню', async () => {
    seedCloud();
    const p = await import('../src/game/platform');
    await p.initPlatform();
    expect(await p.uploadVkSnapshot(withId('other'), 1)).toBe(false);
    expect(p.vkStatus()).toBe('conflict');
    expect(bridge.send.mock.calls.some(([op]) => op === 'VKWebAppStorageSet')).toBe(false);
  });

  it('на пустом снимке после сброса не принимает устаревшую запись из очереди', async () => {
    emptyReset();
    const p = await import('../src/game/platform');
    await p.initPlatform();
    expect(await p.uploadVkSnapshot(json, 1)).toBe(false);
    expect(p.vkStatus()).toBe('conflict');
    expect(remote.get('gdqa_n')).toBe('0');
  });
});
