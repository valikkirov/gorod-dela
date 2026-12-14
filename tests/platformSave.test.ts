import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { City } from '../src/sim/city';
import { Simulation } from '../src/sim/simulation';

const SAVE_KEY = 'gorod-dela:save';
const OFFLINE_KEY = 'gorod-dela:offline:save';
const STAMP_KEY = 'gorod-dela:savedAt';
const fields = new Map<string, string>();
const storage = {
  getItem: (key: string) => fields.get(key) ?? null,
  setItem: (key: string, value: string) => void fields.set(key, value),
  removeItem: (key: string) => void fields.delete(key),
};

function provideSdk(platform: 'yandex' | 'crazygames') {
  const init = vi.fn();
  const write = vi.fn(async () => {});
  const yandex = { on: vi.fn(), getPlayer: vi.fn(async () => ({ getData: async () => ({}), setData: write })) };
  const crazyGames = {
    init,
    environment: 'crazygames',
    game: { loadingStart: vi.fn(), loadingStop: vi.fn(), gameplayStart: vi.fn(), gameplayStop: vi.fn() },
    data: { getItem: vi.fn(() => null), setItem: write, removeItem: vi.fn() },
  };
  if (platform === 'yandex') {
    init.mockResolvedValue(yandex);
    vi.stubGlobal('window', { YaGames: { init } });
  } else {
    init.mockResolvedValue(undefined);
    vi.stubGlobal('window', { CrazyGames: { SDK: crazyGames } });
  }
  return { init, write, yandex, crazyGames };
}

async function loadClient() {
  const platform = await import('../src/game/platform');
  const save = await import('../src/game/save');
  return { ...platform, ...save };
}

describe.each(['yandex', 'crazygames'] as const)('Сохранения на площадке %s', (platform) => {
  const append = vi.fn((script: { onload(): void; onerror(): void }) => script.onload());

  beforeEach(() => {
    vi.resetModules();
    vi.stubEnv('VITE_PLATFORM', platform);
    fields.clear();
    vi.stubGlobal('window', {});
    vi.stubGlobal('location', new URL('http://localhost:5173/'));
    vi.stubGlobal('localStorage', storage);
    vi.stubGlobal('document', { createElement: () => ({}), head: { append } });
    vi.stubGlobal('fetch', vi.fn(() => { throw new Error('В тестах площадок сеть отключена'); }));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it('после загрузки скрипта без SDK защищает основную копию браузера', async () => {
    const city = new City(new Simulation(3));
    const original = JSON.stringify(city.serialize());
    fields.set(SAVE_KEY, original);
    fields.set(STAMP_KEY, '100');
    const client = await loadClient();
    await client.initPlatform();

    expect(client.cloudSaveStatus()).toBe('unavailable');
    const restored = client.loadGame()!;
    expect(restored.main.seed).toBe(3);
    expect(client.isTemporaryGame()).toBe(true);
    restored.main.cash += 100;
    client.saveGame(restored, SAVE_KEY, true);
    expect(client.loadTemporaryGame()?.main.cash).toBe(restored.main.cash);
    expect(fields.get(SAVE_KEY)).toBe(original);
    expect(fields.get(STAMP_KEY)).toBe('100');
    expect(() => client.gameReady()).not.toThrow();
    expect(() => client.setPlaying(true)).not.toThrow();
  });

  it('отказ инициализации блокирует запись в SDK', async () => {
    const { init, write } = provideSdk(platform);
    init.mockRejectedValue(new Error('SDK unavailable'));
    const client = await loadClient();
    await client.initPlatform();

    expect(client.cloudSaveStatus()).toBe('unavailable');
    expect(client.loadGame()).toBeNull();
    client.saveGame(new City(new Simulation(7)), SAVE_KEY, true);
    expect(write).not.toHaveBeenCalled();
    expect(fields.has(SAVE_KEY)).toBe(false);
    expect(fields.has(OFFLINE_KEY)).toBe(true);
  });

  it('поздняя инициализация SDK не снимает ограничение после таймаута', async () => {
    vi.useFakeTimers();
    const { init, write, yandex } = provideSdk(platform);
    let finish!: (value?: typeof yandex) => void;
    init.mockImplementation(() => new Promise<typeof yandex | undefined>((resolve) => { finish = resolve; }));
    const client = await loadClient();
    const starting = client.initPlatform();
    await vi.advanceTimersByTimeAsync(6000);
    await starting;
    expect(client.cloudSaveStatus()).toBe('unavailable');

    finish(platform === 'yandex' ? yandex : undefined);
    await vi.advanceTimersByTimeAsync(1);
    client.saveGame(new City(new Simulation(7)), SAVE_KEY, true);
    expect(client.cloudSaveStatus()).toBe('unavailable');
    expect(write).not.toHaveBeenCalled();
    expect(fields.has(OFFLINE_KEY)).toBe(true);
  });

  it('успешный запуск SDK с пустым хранилищем разрешает сохранить обычную игру', async () => {
    const { write } = provideSdk(platform);
    const client = await loadClient();
    await client.initPlatform();
    expect(client.cloudSaveStatus()).toBe('ready');
    expect(client.loadGame()).toBeNull();
    expect(client.isTemporaryGame()).toBe(false);
    client.saveGame(new City(new Simulation(3)), SAVE_KEY, true);
    expect(write).toHaveBeenCalled();
    expect(fields.has(SAVE_KEY)).toBe(true);
    expect(fields.has(OFFLINE_KEY)).toBe(false);
  });

  it.each(['/preview/test/', '/?seed=7'])('с отключённым облаком на %s сбой загрузки SDK не включает временный режим', async (path) => {
    vi.stubGlobal('location', new URL(path, 'http://localhost:5173/'));
    append.mockImplementationOnce((script) => script.onerror());
    const client = await loadClient();
    await client.initPlatform();
    expect(client.cloudSaveStatus()).toBe('disabled');
    expect(client.loadGame()).toBeNull();
    expect(client.isTemporaryGame()).toBe(false);
    client.saveGame(new City(new Simulation(3)));
    expect(fields.has('gorod-dela:preview:save')).toBe(path.startsWith('/preview/'));
    expect(fields.has(SAVE_KEY)).toBe(false);
    expect(fields.has(OFFLINE_KEY)).toBe(false);
  });

  it('SDK без хранилища оставляет игру доступной в браузере', async () => {
    const { init, yandex, crazyGames } = provideSdk(platform);
    if (platform === 'yandex') init.mockResolvedValue({ ...yandex, getPlayer: async () => undefined });
    else vi.stubGlobal('window', { CrazyGames: { SDK: { ...crazyGames, data: undefined } } });
    const client = await loadClient();
    await client.initPlatform();
    expect(client.cloudSaveStatus()).toBe('unavailable');
    expect(client.isTemporaryGame()).toBe(true);
    expect(() => client.gameReady()).not.toThrow();
    expect(() => client.setPlaying(true)).not.toThrow();
  });

  it('отсутствие результата чтения не означает пустое облако', async () => {
    const { init, write, yandex, crazyGames } = provideSdk(platform);
    if (platform === 'yandex') {
      init.mockResolvedValue({ ...yandex, getPlayer: async () => ({ getData: async () => undefined, setData: write }) });
    } else {
      vi.stubGlobal('window', { CrazyGames: { SDK: { ...crazyGames, data: { ...crazyGames.data, getItem: () => undefined } } } });
    }
    const client = await loadClient();
    await client.initPlatform();
    expect(client.cloudSaveStatus()).toBe('unavailable');
    client.saveGame(new City(new Simulation(3)), SAVE_KEY, true);
    expect(write).not.toHaveBeenCalled();
    expect(fields.has(OFFLINE_KEY)).toBe(true);
  });
});

it('CrazyGames в явно отключённом режиме остаётся обычной браузерной игрой', async () => {
  vi.resetModules();
  vi.stubEnv('VITE_PLATFORM', 'crazygames');
  vi.stubGlobal('location', new URL('http://localhost:5173/'));
  vi.stubGlobal('localStorage', storage);
  vi.stubGlobal('document', { createElement: () => ({}), head: { append: (script: { onload(): void }) => script.onload() } });
  const { crazyGames, write } = provideSdk('crazygames');
  crazyGames.environment = 'disabled';
  fields.clear();
  try {
    const client = await loadClient();
    await client.initPlatform();
    expect(client.cloudSaveStatus()).toBe('disabled');
    expect(client.loadGame()).toBeNull();
    expect(client.isTemporaryGame()).toBe(false);
    client.saveGame(new City(new Simulation(3)), SAVE_KEY, true);
    expect(write).not.toHaveBeenCalled();
    expect(fields.has(SAVE_KEY)).toBe(true);
    expect(fields.has(OFFLINE_KEY)).toBe(false);
  } finally {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  }
});
