import { compressToBase64 } from 'lz-string';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { City } from '../src/sim/city';
import { hm, MINUTES_PER_DAY } from '../src/sim/clock';
import { Simulation } from '../src/sim/simulation';

const SITE = 'https://www.gorod-dela.ru/';
const ACCOUNT = 'gorod-dela:account';
const SAVE = 'gorod-dela:save';
const ID_A = '97f33e24-f209-4252-8e38-42f9a4e0c456';
const ID_B = '70b433ea-f320-44dd-8640-605aece28240';
const city = (seed: number, day: number) => new City(new Simulation(seed, (day - 1) * MINUTES_PER_DAY + hm(6)));
const base64 = (value: unknown) => btoa(Array.from(new TextEncoder().encode(JSON.stringify(value)), (byte) => String.fromCharCode(byte)).join(''));
const token = (id: string, suffix = 'fixture') => `${base64({ a: id })}.${suffix}`;
const callback = (tg: unknown) => `#tgAuthResult=${encodeURIComponent(base64(tg))}`;
const miniApp = (id: number) => new URLSearchParams({ user: JSON.stringify({ id }), hash: 'fixture' }).toString();
const missing = (error: string) => Response.json({ error }, { status: 404 });
const ok = () => Response.json({ ok: true });
const cloud = (seed: number, day: number, savedAt = 100) => Response.json({
  save: compressToBase64(JSON.stringify(city(seed, day).serialize())), day, savedAt,
});

const fields = new Map<string, string>();
const history = { state: null, replaceState: vi.fn() };

function setSession(id: string, telegramId: number) {
  fields.set(ACCOUNT, JSON.stringify({ token: token(id), name: 'Тестовый аккаунт', telegramId: String(telegramId) }));
}

async function clients(url = SITE) {
  vi.resetModules();
  vi.stubGlobal('location', new URL(url));
  const platform = await import('../src/game/platform');
  const saves = await import('../src/game/save');
  const account = await import('../src/game/account');
  return { ...platform, ...saves, ...account };
}

describe('Telegram и облачные сохранения сайта', () => {
  beforeEach(() => {
    fields.clear();
    history.replaceState.mockClear();
    vi.stubGlobal('history', history);
    vi.stubGlobal('window', new EventTarget());
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => fields.get(key) ?? null,
      setItem: (key: string, value: string) => { fields.set(key, value); },
      removeItem: (key: string) => { fields.delete(key); },
    });
    vi.stubGlobal('fetch', vi.fn(() => { throw new Error('В тестах сеть отключена'); }));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('кнопка основного сайта отправляет на прежний Telegram OAuth с адресом возврата', async () => {
    const app = await clients(`${SITE}?lang=ru`);
    expect(app.siteLoginOn()).toBe(true);
    app.loginWithTelegram();
    expect(location.origin).toBe('https://oauth.telegram.org');
    expect(new URL(location.href).searchParams.get('return_to')).toBe(`${SITE}?lang=ru`);
  });

  it('сайт принимает UTF-8 из Telegram и загружает облако независимо от дней гостевой игры', async () => {
    const tg = { id: 11, first_name: 'Валентин', last_name: 'Ёлкин', hash: 'fixture' };
    const local = JSON.stringify(city(7, 17).serialize());
    fields.set(SAVE, local);
    fields.set('gorod-dela:savedAt', '200');
    const fetch = vi.fn(async (_url: string, init: RequestInit) => init.method === 'POST'
      ? Response.json({ token: token(ID_A), name: tg.first_name })
      : init.method === 'GET' ? cloud(3, 8) : Response.json({ ok: true }));
    vi.stubGlobal('fetch', fetch);
    const app = await clients(`${SITE}${callback(tg)}&ref=test`);
    await app.initPlatform();
    expect(JSON.parse(String(fetch.mock.calls[0][1].body))).toEqual({ tg });
    expect(history.replaceState).toHaveBeenCalledWith(null, '', '/#ref=test');
    expect(app.accountName()).toBe(tg.first_name);
    const restored = app.loadGame()!;
    expect(restored.main.seed).toBe(3);
    app.saveGame(restored, SAVE, true);
    expect(fields.get(SAVE)).toBe(local);
    expect(fields.has(`${SAVE}:account:${ID_A}`)).toBe(true);
    expect(JSON.parse(String(fetch.mock.calls[2][1].body))).toMatchObject({ day: 8, baseSavedAt: 100 });
  });

  it('Mini App повторно входит после истечения сессии и читает сохранение с новым токеном', async () => {
    setSession(ID_A, 11);
    const launch = miniApp(11);
    const renewed = token(ID_A, 'renewed');
    const fetch = vi.fn(async (_url: string, _init: RequestInit) => cloud(3, 8));
    fetch.mockResolvedValueOnce(Response.json({}, { status: 401 }));
    fetch.mockResolvedValueOnce(Response.json({ token: renewed, name: 'Игрок' }));
    vi.stubGlobal('fetch', fetch);
    const app = await clients(`${SITE}?src=tg#tgWebAppData=${encodeURIComponent(launch)}`);
    await app.initPlatform();
    expect(fetch.mock.calls.map(([, req]) => req.method)).toEqual(['GET', 'POST', 'GET']);
    expect(JSON.parse(String(fetch.mock.calls[1][1].body))).toEqual({ initData: launch });
    expect(new Headers(fetch.mock.calls[2][1].headers).get('authorization')).toBe(`Bearer ${renewed}`);
    expect(app.loadGame()?.main.today).toBe(8);
  });

  it('Mini App использует данные запуска из SDK и меняет сохранённый чужой аккаунт', async () => {
    setSession(ID_A, 11);
    const launch = miniApp(12);
    vi.stubGlobal('window', Object.assign(new EventTarget(), { Telegram: { WebApp: { initData: launch } } }));
    const fetch = vi.fn(async (_url: string, init: RequestInit) => init.method === 'POST'
      ? Response.json({ token: token(ID_B), name: 'Второй игрок' }) : cloud(5, 6));
    vi.stubGlobal('fetch', fetch);
    const app = await clients(`${SITE}?src=tg`);
    await app.initPlatform();
    expect(JSON.parse(String(fetch.mock.calls[0][1].body))).toEqual({ initData: launch });
    expect(new Headers(fetch.mock.calls[1][1].headers).get('authorization')).toBe(`Bearer ${token(ID_B)}`);
    expect(app.loadGame()?.main.seed).toBe(5);
  });

  it('смена сессии в соседней вкладке не отправляет сохранение под новым токеном', async () => {
    setSession(ID_A, 11);
    const fetch = vi.fn(async (_url: string, _init: RequestInit) => cloud(3, 8));
    vi.stubGlobal('fetch', fetch);
    const app = await clients();
    await app.initPlatform();
    const restored = app.loadGame()!;
    setSession(ID_B, 12);
    app.saveGame(restored, SAVE, true);
    await vi.waitFor(() => expect(app.cloudSaveStatus()).toBe('unavailable'));
    expect(fetch.mock.calls.map(([, req]) => req.method)).toEqual(['GET']);
    expect(fields.has(`${SAVE}:account:${ID_A}`)).toBe(true);
    expect(fields.has(`${SAVE}:account:${ID_B}`)).toBe(false);
  });

  it('после конфликта сохраняет прогресс отдельно и загружает новую облачную версию', async () => {
    setSession(ID_A, 11);
    const fetch = vi.fn(async (_url: string, init: RequestInit) => init.method === 'PUT'
      ? Response.json({ error: 'conflict' }, { status: 409 }) : cloud(3, 8));
    vi.stubGlobal('fetch', fetch);
    const app = await clients();
    await app.initPlatform();
    const restored = app.loadGame()!;
    restored.main.cash += 500;
    app.saveGame(restored, SAVE, true);
    await vi.waitFor(() => expect(app.isTemporaryGame()).toBe(true));
    app.saveGame(restored, SAVE, true);
    expect(fetch.mock.calls.map(([, req]) => req.method)).toEqual(['GET', 'PUT']);

    fetch.mockResolvedValueOnce(cloud(4, 9, 200));
    const reloaded = await clients();
    await reloaded.initPlatform();
    expect(reloaded.loadGame()?.main.seed).toBe(4);
    expect(reloaded.loadTemporaryGame()?.main.cash).toBe(restored.main.cash);
  });

  it('сброс ждёт подтверждения автосохранения и удаления перед очисткой браузера', async () => {
    setSession(ID_A, 11);
    let finishWrite!: (response: Response) => void;
    let finishReset!: (response: Response) => void;
    const fetch = vi.fn<(url: string, init: RequestInit) => Promise<Response>>()
      .mockResolvedValueOnce(cloud(3, 8))
      .mockReturnValueOnce(new Promise((resolve) => { finishWrite = resolve; }))
      .mockReturnValueOnce(new Promise((resolve) => { finishReset = resolve; }))
      .mockResolvedValueOnce(missing('none'))
      .mockResolvedValueOnce(ok());
    vi.stubGlobal('fetch', fetch);
    const onReset = vi.fn();
    window.addEventListener('gorod-dela:reset', onReset);
    const app = await clients();
    await app.initPlatform();
    app.saveGame(app.loadGame()!, SAVE, true);
    const localKey = `${SAVE}:account:${ID_A}`;
    const stored = fields.get(localKey);
    const savedAt = JSON.parse(String(fetch.mock.calls[1][1].body)).savedAt;
    const reset = app.clearSave();
    app.saveGame(city(4, 9), SAVE, true);
    expect(await app.clearSave()).toBe(false);
    expect(fetch.mock.calls.map(([, request]) => request.method)).toEqual(['GET', 'PUT']);
    expect(fields.get(localKey)).toBe(stored);
    expect(onReset).not.toHaveBeenCalled();

    finishWrite(ok());
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(3));
    expect(fetch.mock.calls[2][1].method).toBe('DELETE');
    expect(JSON.parse(String(fetch.mock.calls[2][1].body))).toEqual({ baseSavedAt: savedAt });
    expect(fields.get(localKey)).toBe(stored);
    expect(onReset).not.toHaveBeenCalled();

    finishReset(ok());
    expect(await reset).toBe(true);
    expect(fields.has(localKey)).toBe(false);
    expect(onReset).toHaveBeenCalledOnce();
    const reloaded = await clients();
    await reloaded.initPlatform();
    expect(reloaded.loadGame()).toBeNull();
    reloaded.saveGame(city(5, 1), SAVE, true);
    expect(JSON.parse(String(fetch.mock.calls[4][1].body))).toMatchObject({ baseSavedAt: null, day: 1 });
  });

  it.each([409, 503])('не отправляет сброс после отказа незавершённой записи (%s)', async (status) => {
    setSession(ID_A, 11);
    let finishWrite!: (response: Response) => void;
    const fetch = vi.fn<(url: string, init: RequestInit) => Promise<Response>>()
      .mockResolvedValueOnce(cloud(3, 8))
      .mockReturnValueOnce(new Promise((resolve) => { finishWrite = resolve; }));
    vi.stubGlobal('fetch', fetch);
    const onReset = vi.fn();
    window.addEventListener('gorod-dela:reset', onReset);
    const app = await clients();
    await app.initPlatform();
    const restored = app.loadGame()!;
    app.saveGame(restored, SAVE, true);
    const localKey = `${SAVE}:account:${ID_A}`;
    const stored = fields.get(localKey);
    const reset = app.clearSave();
    finishWrite(Response.json({ error: 'failed' }, { status }));

    expect(await reset).toBe(false);
    expect(onReset).not.toHaveBeenCalled();
    expect(app.cloudSaveStatus()).toBe('unavailable');
    expect(fields.get(localKey)).toBe(stored);
    restored.main.cash += 500;
    app.saveGame(restored, SAVE, true);
    expect(app.loadTemporaryGame()?.main.cash).toBe(restored.main.cash);
    expect(fields.get(localKey)).toBe(stored);
    expect(fetch.mock.calls.map(([, request]) => request.method)).toEqual(['GET', 'PUT']);
  });

  it('HTTP 200 без подтверждения удаления не очищает основную копию', async () => {
    setSession(ID_A, 11);
    const stored = JSON.stringify(city(3, 8).serialize());
    const localKey = `${SAVE}:account:${ID_A}`;
    fields.set(localKey, stored);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(cloud(3, 8)).mockResolvedValueOnce(Response.json({})));
    const app = await clients();
    await app.initPlatform();
    expect(await app.clearSave()).toBe(false);
    expect(fields.get(localKey)).toBe(stored);
    expect(app.cloudSaveStatus()).toBe('unavailable');
  });

  it('по таймауту незавершённой записи сброс завершается без удаления копии', async () => {
    vi.useFakeTimers();
    setSession(ID_A, 11);
    const fetch = vi.fn<(url: string, init: RequestInit) => Promise<Response>>()
      .mockResolvedValueOnce(cloud(3, 8))
      .mockImplementationOnce((_url, request) => new Promise((_resolve, reject) => {
        request.signal?.addEventListener('abort', () => reject(request.signal?.reason), { once: true });
      }));
    vi.stubGlobal('fetch', fetch);
    const app = await clients();
    await app.initPlatform();
    app.saveGame(app.loadGame()!, SAVE, true);
    const localKey = `${SAVE}:account:${ID_A}`;
    const before = fields.get(localKey);
    const reset = app.clearSave();
    await vi.advanceTimersByTimeAsync(6000);

    expect(await reset).toBe(false);
    expect(fields.get(localKey)).toBe(before);
    expect(app.cloudSaveStatus()).toBe('unavailable');
    expect(fetch.mock.calls.map(([, request]) => request.method)).toEqual(['GET', 'PUT']);
  });

  it('старый сервер отдаёт существующий прогресс, изменения и сброс остаются временными', async () => {
    setSession(ID_A, 11);
    const fetch = vi.fn<(url: string, init: RequestInit) => Promise<Response>>()
      .mockResolvedValueOnce(missing('unknown'))
      .mockResolvedValueOnce(cloud(3, 8))
      .mockResolvedValueOnce(missing('unknown'))
      .mockResolvedValueOnce(cloud(3, 8));
    vi.stubGlobal('fetch', fetch);
    const localKey = `${SAVE}:account:${ID_A}`;
    const stored = JSON.stringify(city(4, 9).serialize());
    fields.set(localKey, stored);
    const app = await clients();
    await app.initPlatform();
    expect(app.accountName()).toBe('Тестовый аккаунт');
    const restored = app.loadGame()!;
    expect(restored.main.seed).toBe(3);
    expect(app.isTemporaryGame()).toBe(true);
    app.saveGame(restored, SAVE, true);
    expect(app.loadTemporaryGame()?.main.seed).toBe(3);
    expect(await app.clearSave()).toBe(true);
    const reloaded = await clients();
    await reloaded.initPlatform();
    expect(reloaded.loadGame()).toBeNull();
    expect(fields.get(localKey)).toBe(stored);
    expect(fetch.mock.calls.map(([url, request]) => [new URL(url).searchParams.get('action'), request.method]))
      .toEqual([['save-v2', 'GET'], ['save', 'GET'], ['save-v2', 'GET'], ['save', 'GET']]);
  });

  it.each(['пустое облако', 'отметка удаления'])('ответ старого сервера «%s» не разрешает запись', async (scenario) => {
    setSession(ID_A, 11);
    const fetch = vi.fn().mockResolvedValueOnce(missing('unknown'))
      .mockResolvedValueOnce(scenario === 'пустое облако' ? missing('none') : Response.json({ deleted: true }));
    vi.stubGlobal('fetch', fetch);
    const app = await clients();
    await app.initPlatform();
    expect(app.loadGame()).toBeNull();
    expect(app.isTemporaryGame()).toBe(true);
    app.saveGame(city(5, 1), SAVE, true);
    expect(app.loadTemporaryGame()?.main.seed).toBe(5);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it.each(['PUT', 'DELETE'])('после отката сервера открытая вкладка не повторяет %s через старый API', async (method) => {
    setSession(ID_A, 11);
    const fetch = vi.fn<(url: string, init: RequestInit) => Promise<Response>>()
      .mockResolvedValueOnce(cloud(3, 8))
      .mockResolvedValueOnce(missing('unknown'));
    vi.stubGlobal('fetch', fetch);
    const app = await clients();
    await app.initPlatform();
    const restored = app.loadGame()!;
    const stored = JSON.stringify(restored.serialize());
    const localKey = `${SAVE}:account:${ID_A}`;
    fields.set(localKey, stored);
    if (method === 'DELETE') expect(await app.clearSave()).toBe(false);
    else app.saveGame(restored, SAVE, true);
    await vi.waitFor(() => expect(app.cloudSaveStatus()).toBe('unavailable'));
    expect(fields.get(localKey)).toBe(stored);
    expect(fetch.mock.calls.map(([url, request]) => [new URL(url).searchParams.get('action'), request.method]))
      .toEqual([['save-v2', 'GET'], ['save-v2', method]]);
  });

  it('после таймаута запоздавший вход не меняет сессию временной игры', async () => {
    vi.useFakeTimers();
    let finish!: (response: Response) => void;
    const fetch = vi.fn(async (_url: string, _init: RequestInit) => new Promise<Response>((resolve) => { finish = resolve; }));
    vi.stubGlobal('fetch', fetch);
    const app = await clients(`${SITE}${callback({ id: 11 })}`);
    const loading = app.initPlatform();
    await vi.advanceTimersByTimeAsync(6000);
    await loading;
    expect(app.cloudSaveStatus()).toBe('unavailable');
    finish(Response.json({ token: token(ID_A), name: 'Игрок' }));
    await vi.advanceTimersByTimeAsync(1);
    expect(fields.has(ACCOUNT)).toBe(false);
    expect(fetch.mock.calls.map(([, req]) => req.method)).toEqual(['POST']);
  });
});
