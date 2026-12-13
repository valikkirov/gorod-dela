import { compressToBase64 } from 'lz-string';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { initPlatform } from '../src/game/platform';
import { importSave, loadGame, saveGame } from '../src/game/save';
import { City } from '../src/sim/city';
import { Simulation } from '../src/sim/simulation';

const SAVE_KEY = 'gorod-dela:save';
const fields = new Map<string, string>();
const store = {
  getItem: (key: string) => fields.get(key) ?? null,
  setItem: vi.fn((key: string, value: string) => void fields.set(key, value)),
};

const city = (seed: number) => new City(new Simulation(seed));
const file = (body: unknown) => new File([JSON.stringify(body)], 'game.json');
const exportOf = (c: City) => file({ tag: 'gorod-dela-save', data: c.serialize() });

function mockCloud(data: unknown, savedAt: number) {
  fields.set('gorod-dela:account', JSON.stringify({ token: 'test', name: 'Игрок' }));
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ save: compressToBase64(JSON.stringify(data)), savedAt })));
}

describe('Сохранение игры', () => {
  beforeEach(() => {
    fields.clear();
    store.setItem.mockClear();
    vi.stubGlobal('localStorage', store);
    vi.stubGlobal('location', new URL('http://localhost:5173/'));
    vi.stubGlobal('window', new EventTarget());
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('повреждённая копия из облака не мешает загрузить рабочую копию из браузера', async () => {
    fields.set(SAVE_KEY, JSON.stringify(city(3).serialize()));
    mockCloud({ version: 2 }, Date.now());
    await initPlatform();
    expect(loadGame()?.main.seed).toBe(3);
  });

  it('повреждённый файл и отказ браузера не затирают игру и не выключают автосохранение', async () => {
    const previous = JSON.stringify(city(3).serialize());
    const reset = vi.fn();
    window.addEventListener('gorod-dela:reset', reset);
    fields.set(SAVE_KEY, previous);
    expect(await importSave(file(null))).toBe('Это не файл игры');
    expect(await importSave(file({ tag: 'gorod-dela-save', data: { version: 2 } }))).toBe('Это не файл игры');
    store.setItem.mockImplementationOnce(() => { throw new Error('quota'); });
    expect(await importSave(exportOf(city(7)))).toMatch(/^Браузер не дал записать игру/);
    expect(fields.get(SAVE_KEY)).toBe(previous);
    expect(reset).not.toHaveBeenCalled();
  });

  it('успешная загрузка файла побеждает прежнюю облачную копию при перезапуске', async () => {
    mockCloud(city(3).serialize(), Date.now() - 1000);
    await initPlatform();
    expect(loadGame()?.main.seed).toBe(3);
    expect(await importSave(exportOf(city(7)))).toBeNull();
    await initPlatform();
    expect(loadGame()?.main.seed).toBe(7);
  });

  it('зависшее облако не блокирует запуск и не получает запись после таймаута', async () => {
    vi.useFakeTimers();
    const fetch = vi.fn(() => new Promise<Response>(() => {}));
    fields.set('gorod-dela:account', JSON.stringify({ token: 'test', name: 'Игрок' }));
    fields.set(SAVE_KEY, JSON.stringify(city(3).serialize()));
    vi.stubGlobal('fetch', fetch);
    const loading = initPlatform();
    await vi.advanceTimersByTimeAsync(6000);
    await loading;
    const restored = loadGame()!;
    expect(restored.main.seed).toBe(3);
    saveGame(restored, SAVE_KEY, true);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
