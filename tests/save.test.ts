import { compressToBase64, decompressFromBase64 } from 'lz-string';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { initPlatform } from '../src/game/platform';
import { clearSave, importSave, isTemporaryGame, loadGame, saveGame } from '../src/game/save';
import { City } from '../src/sim/city';
import { hm, MINUTES_PER_DAY } from '../src/sim/clock';
import { Simulation } from '../src/sim/simulation';

const SAVE_KEY = 'gorod-dela:save';
const OFFLINE_KEY = 'gorod-dela:offline:save';
const STAMP_KEY = 'gorod-dela:savedAt';
const DAY_KEY = 'gorod-dela:savedDay';
const fields = new Map<string, string>();
const store = {
  getItem: (key: string) => fields.get(key) ?? null,
  setItem: vi.fn((key: string, value: string) => void fields.set(key, value)),
  removeItem: (key: string) => void fields.delete(key),
};

const city = (seed: number, day = 1) => new City(new Simulation(seed, (day - 1) * MINUTES_PER_DAY + hm(6)));
const file = (body: unknown) => new File([JSON.stringify(body)], 'game.json');
const exportOf = (c: City) => file({ tag: 'gorod-dela-save', data: c.serialize() });

const cloudResponse = (data: unknown, savedAt: number, day?: number) =>
  Response.json({ save: compressToBase64(JSON.stringify(data)), savedAt, day });

function mockAccount(read: () => Response | Promise<Response>) {
  fields.set('gorod-dela:account', JSON.stringify({ token: 'test', name: 'Игрок' }));
  const fetch = vi.fn(async (_url: string, init: RequestInit) =>
    init.method === 'GET' ? read() : Response.json({ ok: true }));
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

function saveInBrowser(c: City, savedAt: number) {
  fields.set(SAVE_KEY, JSON.stringify(c.serialize()));
  fields.set(STAMP_KEY, String(savedAt));
  fields.set(DAY_KEY, String(c.main.today));
}

async function reloadWithSameStorage() {
  vi.resetModules();
  const platform = await import('../src/game/platform');
  const saves = await import('../src/game/save');
  await platform.initPlatform();
  return saves;
}

describe('Сохранение игры', () => {
  beforeEach(() => {
    fields.clear();
    store.setItem.mockClear();
    vi.stubGlobal('localStorage', store);
    vi.stubGlobal('location', new URL('http://localhost:5173/'));
    vi.stubGlobal('window', new EventTarget());
    vi.stubGlobal('fetch', vi.fn(() => { throw new Error('В тесте не настроен ответ API'); }));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('повреждённая копия из облака не мешает загрузить рабочую копию из браузера', async () => {
    fields.set(SAVE_KEY, JSON.stringify(city(3).serialize()));
    const fetch = mockAccount(() => cloudResponse({ version: 2 }, Date.now()));
    await initPlatform();
    const restored = loadGame()!;
    expect(restored.main.seed).toBe(3);
    saveGame(restored, SAVE_KEY, true);
    expect(fetch.mock.calls.map(([, init]) => init.method)).toEqual(['GET']);
  });

  it('повреждённый файл и отказ браузера не затирают игру и не выключают автосохранение', async () => {
    const previous = JSON.stringify(city(3).serialize());
    const reset = vi.fn();
    window.addEventListener('gorod-dela:reset', reset);
    fields.set(SAVE_KEY, previous);
    await initPlatform();
    expect(loadGame()?.main.seed).toBe(3);
    expect(await importSave(file(null))).toBe('Это не файл игры');
    expect(await importSave(file({ tag: 'gorod-dela-save', data: { version: 2 } }))).toBe('Это не файл игры');
    store.setItem.mockImplementationOnce(() => { throw new Error('quota'); });
    expect(await importSave(exportOf(city(7)))).toMatch(/^Браузер не дал записать игру/);
    expect(fields.get(SAVE_KEY)).toBe(previous);
    expect(reset).not.toHaveBeenCalled();
  });

  it('успешная загрузка файла побеждает прежнюю облачную копию при перезапуске', async () => {
    const previous = city(3, 12);
    const savedAt = Date.now() - 1000;
    mockAccount(() => cloudResponse(previous.serialize(), savedAt, previous.main.today));
    await initPlatform();
    expect(loadGame()?.main.seed).toBe(3);
    expect(await importSave(exportOf(city(7)))).toBeNull();
    await initPlatform();
    expect(loadGame()?.main.seed).toBe(7);
  });

  it('зависшее облако не блокирует запуск и не получает запись после таймаута', async () => {
    vi.useFakeTimers();
    const fetch = mockAccount(() => new Promise<Response>(() => {}));
    fields.set(SAVE_KEY, JSON.stringify(city(3).serialize()));
    const loading = initPlatform();
    await vi.advanceTimersByTimeAsync(6000);
    await loading;
    const restored = loadGame()!;
    expect(restored.main.seed).toBe(3);
    saveGame(restored, SAVE_KEY, true);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it.each([500, 503])('HTTP %i оставляет рабочую копию и её метку, а записи идут только во временную игру', async (status) => {
    const previous = city(3, 6);
    const savedAt = Date.now() - 60_000;
    saveInBrowser(previous, savedAt);
    const fetch = mockAccount(() => Response.json({ error: 'server' }, { status }));
    await initPlatform();

    const restored = loadGame()!;
    expect(restored.main.seed).toBe(3);
    restored.main.cash += 500;
    saveGame(restored);
    saveGame(restored, SAVE_KEY, true);
    expect(fetch.mock.calls.map(([, init]) => init.method)).toEqual(['GET']);
    expect(fields.get(SAVE_KEY)).toBe(JSON.stringify(previous.serialize()));
    expect(fields.get(STAMP_KEY)).toBe(String(savedAt));
    expect(fields.get(DAY_KEY)).toBe('6');
    expect(fields.has(OFFLINE_KEY)).toBe(true);
  });

  it('после таймаута на новом устройстве временная игра сохраняется, а перезапуск возвращает облачную', async () => {
    vi.useFakeTimers();
    const time = Date.now();
    const previous = city(3, 8);
    let finishRead!: (response: Response) => void;
    const pending = new Promise<Response>((resolve) => { finishRead = resolve; });
    const fetch = mockAccount(() => pending);
    const starting = initPlatform();
    await vi.advanceTimersByTimeAsync(6000);
    await starting;
    expect(loadGame()).toBeNull();

    const temporary = city(7, 12);
    saveGame(temporary, SAVE_KEY, true);
    const offline = fields.get(OFFLINE_KEY);
    expect(offline).toBeDefined();
    expect(fields.has(SAVE_KEY)).toBe(false);
    expect(fields.has(STAMP_KEY)).toBe(false);
    finishRead(cloudResponse(previous.serialize(), time, previous.main.today));
    await vi.advanceTimersByTimeAsync(1);
    saveGame(temporary, SAVE_KEY, true);
    const savedOffline = fields.get(OFFLINE_KEY);
    expect(fetch.mock.calls.map(([, init]) => init.method)).toEqual(['GET']);

    fetch.mockResolvedValueOnce(cloudResponse(previous.serialize(), time, previous.main.today));
    const restarted = await reloadWithSameStorage();
    const restored = restarted.loadGame()!;
    expect(restored.main.seed).toBe(3);
    expect(restored.main.today).toBe(8);
    expect(fields.get(OFFLINE_KEY)).toBe(savedOffline);
    restarted.saveGame(restored, SAVE_KEY, true);
    expect(fetch.mock.calls.map(([, init]) => init.method)).toEqual(['GET', 'GET', 'PUT']);
    const body = JSON.parse(String(fetch.mock.calls[2][1].body));
    expect(JSON.parse(decompressFromBase64(body.save)).main.seed).toBe(3);
  });

  it('более развитая облачная игра выигрывает у устаревшей браузерной с обновлённой меткой', async () => {
    const now = Date.now();
    saveInBrowser(city(7, 2), now);
    const cloud = city(3, 8);
    mockAccount(() => cloudResponse(cloud.serialize(), now - 60_000, cloud.main.today));
    await initPlatform();
    const restored = loadGame()!;
    expect(restored.main.seed).toBe(3);
    expect(restored.main.today).toBe(8);
  });

  it('при подтверждённом HTTP 404 продолжает временную игру и разрешает первое облачное сохранение', async () => {
    const fetch = mockAccount(() => Response.json({ error: 'server' }, { status: 503 }));
    await initPlatform();
    expect(loadGame()).toBeNull();
    saveGame(city(7, 2), SAVE_KEY, true);
    expect(fetch.mock.calls.map(([, init]) => init.method)).toEqual(['GET']);

    fetch.mockResolvedValueOnce(Response.json({ error: 'none' }, { status: 404 }));
    const restarted = await reloadWithSameStorage();
    const restored = restarted.loadGame()!;
    expect(restored.main.seed).toBe(7);
    expect(restored.main.today).toBe(2);
    restarted.saveGame(restored, SAVE_KEY, true);
    expect(fetch.mock.calls.map(([, init]) => init.method)).toEqual(['GET', 'GET', 'PUT']);
    expect(fields.has(SAVE_KEY)).toBe(true);
  });

  it('HTTP 404 не позволяет временной игре заменить основную копию браузера', async () => {
    const previous = city(3, 8);
    saveInBrowser(previous, Date.now() - 60_000);
    const fetch = mockAccount(() => Response.json({ error: 'server' }, { status: 503 }));
    await initPlatform();
    expect(loadGame()?.main.seed).toBe(3);
    expect(isTemporaryGame()).toBe(true);
    saveGame(city(7, 12), SAVE_KEY, true);
    const backup = fields.get(OFFLINE_KEY);

    fetch.mockResolvedValueOnce(Response.json({ error: 'none' }, { status: 404 }));
    const online = await reloadWithSameStorage();
    const resumed = online.loadGame()!;
    expect(resumed.main.seed).toBe(3);
    expect(online.isTemporaryGame()).toBe(false);
    expect(online.loadTemporaryGame()?.main.seed).toBe(7);
    online.saveGame(resumed, SAVE_KEY, true);
    const body = JSON.parse(String(fetch.mock.calls.at(-1)?.[1].body));
    expect(JSON.parse(decompressFromBase64(body.save)).main.seed).toBe(3);
    expect(fields.get(OFFLINE_KEY)).toBe(backup);
  });

  it('после восстановления связи даже более старую временную копию можно открыть и сохранить отдельно', async () => {
    const now = Date.now();
    const primary = city(3, 8);
    saveInBrowser(primary, now);
    const copy = city(7, 12);
    fields.set(OFFLINE_KEY, JSON.stringify({ savedAt: now - 60_000, json: JSON.stringify(copy.serialize()) }));
    const fetch = mockAccount(() => cloudResponse(primary.serialize(), now, 8));
    const online = await reloadWithSameStorage();
    expect(online.loadGame()?.main.seed).toBe(3);
    expect(online.isTemporaryGame()).toBe(false);
    expect(online.loadTemporaryGame()?.main.seed).toBe(7);

    vi.stubGlobal('location', new URL('http://localhost:5173/?temporary-save=1'));
    const temporary = await reloadWithSameStorage();
    const restored = temporary.loadGame()!;
    expect(restored.main.seed).toBe(7);
    expect(temporary.isTemporaryGame()).toBe(true);
    restored.main.cash += 100;
    temporary.saveGame(restored, SAVE_KEY, true);
    expect(temporary.loadTemporaryGame()?.main.cash).toBe(restored.main.cash);
    temporary.clearSave();
    expect(temporary.loadGame()).toBeNull();
    expect(temporary.isTemporaryGame()).toBe(true);
    expect(fetch.mock.calls.map(([, init]) => init.method)).toEqual(['GET', 'GET']);
    expect(fields.get(SAVE_KEY)).toBe(JSON.stringify(primary.serialize()));
    expect(fields.get(STAMP_KEY)).toBe(String(now));

    vi.stubGlobal('location', new URL('http://localhost:5173/'));
    const returned = await reloadWithSameStorage();
    expect(returned.loadGame()?.main.seed).toBe(3);
    expect(returned.isTemporaryGame()).toBe(false);
  });

  it('импорт выгруженной временной копии в основную игру требует подтверждения', async () => {
    const previous = city(3, 8);
    const time = Date.now() - 60_000;
    saveInBrowser(previous, time);
    const fetch = mockAccount(() => cloudResponse(previous.serialize(), time, 8));
    await initPlatform();
    expect(loadGame()?.main.seed).toBe(3);
    const reset = vi.fn();
    window.addEventListener('gorod-dela:reset', reset);
    const backup = file({ tag: 'gorod-dela-save', temporary: true, data: city(7).serialize() });
    const confirm = vi.fn(() => false);

    expect(await importSave(backup)).toBe('Импорт отменён. Текущая игра сохранена.');
    expect(await importSave(backup, SAVE_KEY, confirm)).toBe('Импорт отменён. Текущая игра сохранена.');
    expect(confirm).toHaveBeenCalledOnce();
    expect(fields.get(SAVE_KEY)).toBe(JSON.stringify(previous.serialize()));
    expect(fields.get(STAMP_KEY)).toBe(String(time));
    expect(reset).not.toHaveBeenCalled();
    expect(fetch.mock.calls.map(([, init]) => init.method)).toEqual(['GET']);

    confirm.mockReturnValue(true);
    expect(await importSave(backup, SAVE_KEY, confirm)).toBeNull();
    expect(reset).toHaveBeenCalledOnce();
    const imported = await reloadWithSameStorage();
    expect(imported.loadGame()?.main.seed).toBe(7);
  });

  it('при сбое входа в Mini App держит игру отдельно до успешной проверки облака', async () => {
    vi.stubGlobal('location', new URL('http://localhost:5173/#tgWebAppData=test'));
    const fetch = vi.fn(async (_url: string, _init: RequestInit) => Response.json({ error: 'server' }, { status: 503 }));
    vi.stubGlobal('fetch', fetch);
    const offline = await reloadWithSameStorage();
    expect(offline.loadGame()).toBeNull();
    offline.saveGame(city(7, 12), SAVE_KEY, true);
    expect(fetch.mock.calls.map(([, init]) => init.method)).toEqual(['POST']);
    expect(fields.has(SAVE_KEY)).toBe(false);
    expect(fields.has(OFFLINE_KEY)).toBe(true);

    fetch.mockResolvedValueOnce(Response.json({ token: 'test', name: 'Игрок' }));
    fetch.mockResolvedValueOnce(cloudResponse(city(3, 8).serialize(), Date.now() - 60_000, 8));
    const online = await reloadWithSameStorage();
    expect(online.loadGame()?.main.seed).toBe(3);
    expect(fetch.mock.calls.map(([, init]) => init.method)).toEqual(['POST', 'POST', 'GET']);
  });

  it('продолжает временную игру после истечения сессии, пока облако не проверено', async () => {
    const fetch = mockAccount(() => Response.json({ error: 'no-session' }, { status: 401 }));
    await initPlatform();
    expect(loadGame()).toBeNull();
    saveGame(city(7, 2), SAVE_KEY, true);

    const restarted = await reloadWithSameStorage();
    const restored = restarted.loadGame()!;
    expect(restored.main.seed).toBe(7);
    restarted.saveGame(restored, SAVE_KEY, true);
    expect(fetch.mock.calls.map(([, init]) => init.method)).toEqual(['GET']);
    expect(fields.has(SAVE_KEY)).toBe(false);
    expect(fields.has(STAMP_KEY)).toBe(false);
  });

  it('сброс при сбое облака сбрасывает временную игру и сохраняет прежнюю копию', async () => {
    const previous = city(3, 6);
    saveInBrowser(previous, Date.now() - 60_000);
    const fetch = mockAccount(() => Response.json({ error: 'server' }, { status: 503 }));
    await initPlatform();
    expect(loadGame()?.main.seed).toBe(3);
    clearSave();
    expect(fetch.mock.calls.map(([, init]) => init.method)).toEqual(['GET']);
    expect(fields.get(SAVE_KEY)).toBe(JSON.stringify(previous.serialize()));
    expect(loadGame()).toBeNull();
  });

  it('локальный сброс до входа в аккаунт не перекрывает облачную копию', async () => {
    await initPlatform();
    clearSave();
    vi.stubGlobal('location', new URL('http://localhost:5173/#tgWebAppData=test'));
    const fetch = vi.fn()
      .mockResolvedValueOnce(Response.json({ token: 'test', name: 'Игрок' }))
      .mockResolvedValueOnce(cloudResponse(city(3, 8).serialize(), Date.now() - 60_000, 8));
    vi.stubGlobal('fetch', fetch);

    const restarted = await reloadWithSameStorage();
    expect(restarted.loadGame()?.main.seed).toBe(3);
  });
});
