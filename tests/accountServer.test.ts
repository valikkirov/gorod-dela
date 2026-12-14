// @ts-nocheck — тест сервера (Node), типов Node в проекте нет
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { beforeAll, describe, expect, it, vi } from 'vitest';

// Сервер аккаунтов (server/account): подписи Telegram, сессия, сохранение. Хранилище — в памяти
const BOT = '123456:TEST-token';
process.env.TG_BOT_TOKEN = BOT;
const require = createRequire(import.meta.url);
// eslint-disable-next-line @typescript-eslint/no-var-requires
const api = require('../server/account/index.js');

const store = new Map<string, string>();
const etag = (value: string) => `"${crypto.createHash('sha256').update(value).digest('hex')}"`;
beforeAll(() => {
  vi.stubGlobal('fetch', async (url: string, init: { method: string; body?: string; headers?: HeadersInit }) => {
    const key = url.split('/').slice(4).join('/');
    const old = store.get(key);
    const headers = new Headers(init.headers);
    if (init.method === 'GET') return old === undefined ? new Response('', { status: 404 }) : new Response(old, { headers: { etag: etag(old) } });
    if (init.method === 'PUT') {
      const match = headers.get('if-match');
      if ((match && (old === undefined || etag(old) !== match)) || (headers.get('if-none-match') === '*' && old !== undefined)) {
        return new Response('', { status: 412 });
      }
      store.set(key, init.body ?? '');
    }
    return new Response('');
  });
});

const hmac = (key: crypto.BinaryLike, data: string) => crypto.createHmac('sha256', key).update(data).digest();

function initData(user: object, authDate = Math.floor(Date.now() / 1000)): string {
  const p = new URLSearchParams({ auth_date: String(authDate), query_id: 'q1', user: JSON.stringify(user) });
  const check = [...p.entries()].map(([k, v]) => `${k}=${v}`).sort().join('\n');
  p.set('hash', hmac(hmac('WebAppData', BOT), check).toString('hex'));
  return p.toString();
}

function widget(fields: Record<string, string | number>): Record<string, string | number> {
  const check = Object.keys(fields).sort().map((k) => `${k}=${fields[k]}`).join('\n');
  return { ...fields, hash: hmac(crypto.createHash('sha256').update(BOT).digest(), check).toString('hex') };
}

const call = (method: string, action: string, body?: unknown, token?: string, query: Record<string, string> = {}) =>
  api.handler(
    {
      httpMethod: method,
      queryStringParameters: { action, ...query },
      headers: { Origin: 'https://www.gorod-dela.ru', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? '' : JSON.stringify(body),
    },
    { token: { access_token: 'iam' } },
  );

describe('Сервер аккаунтов', () => {
  it('принимает подписанные данные Mini App и отвергает подделку', () => {
    const data = initData({ id: 42, first_name: 'Валя', username: 'valya' });
    expect(api.telegramFromInitData(data)).toMatchObject({ id: 42, username: 'valya' });
    expect(api.telegramFromInitData(data.replace('42', '43'))).toBeNull();
    // Старые данные запуска (больше суток) не годятся
    expect(api.telegramFromInitData(initData({ id: 42 }, Math.floor(Date.now() / 1000) - 2 * 86_400))).toBeNull();
  });

  it('принимает вход через Telegram на сайте', () => {
    const tg = widget({ id: 42, first_name: 'Валя', auth_date: Math.floor(Date.now() / 1000) });
    expect(api.telegramFromWidget(tg)).toMatchObject({ id: 42 });
    expect(api.telegramFromWidget({ ...tg, id: 7 })).toBeNull();
  });

  it('тот же игрок из Mini App и с сайта попадает в один аккаунт и видит своё сохранение', async () => {
    const a = JSON.parse((await call('POST', 'auth', { initData: initData({ id: 77, first_name: 'Аня' }) })).body);
    expect(a.token).toBeTruthy();
    expect((await call('GET', 'save', undefined, a.token)).statusCode).toBe(404);
    expect((await call('PUT', 'save', { save: 'abc', savedAt: 100, day: 5 }, a.token)).statusCode).toBe(200);
    const b = JSON.parse((await call('POST', 'auth', { tg: widget({ id: 77, first_name: 'Аня', auth_date: Math.floor(Date.now() / 1000) }) })).body);
    const got = await call('GET', 'save', undefined, b.token);
    expect(JSON.parse(got.body)).toMatchObject({ save: 'abc', day: 5 });
    // Более старое сохранение не затирает новое
    expect((await call('PUT', 'save', { save: 'old', savedAt: 50, day: 4 }, b.token)).statusCode).toBe(409);
    // Новый день — прошлое сохранение остаётся копией
    expect((await call('PUT', 'save', { save: 'new', savedAt: 200, day: 6 }, b.token)).statusCode).toBe(200);
    expect(JSON.parse((await call('GET', 'save-v2', undefined, b.token)).body)).toMatchObject({ save: 'new' });
    expect((await call('PUT', 'save', { save: 'stale-pr-client', savedAt: 300, baseSavedAt: 100 }, b.token)).statusCode).toBe(409);
    expect((await call('DELETE', 'save', undefined, b.token)).statusCode).toBe(200);
    expect((await call('GET', 'save', undefined, b.token)).statusCode).toBe(404);
    expect([...store.keys()].some((k) => k.endsWith('.prev.json'))).toBe(true);
  });

  it('без сессии или с поддельной — отказ', async () => {
    expect((await call('GET', 'save')).statusCode).toBe(401);
    const signed = api.sign({ a: 'x', exp: Date.now() + 60_000 });
    const forged = signed.slice(0, -1) + (signed.endsWith('A') ? 'Q' : 'A');
    expect((await call('GET', 'save', undefined, forged)).statusCode).toBe(401);
  });

  it('проверяет прочитанную версию перед записью и сбросом облачной игры', async () => {
    const { token } = JSON.parse((await call('POST', 'auth', { initData: initData({ id: 88, first_name: 'Тест' }) })).body);
    expect((await call('PUT', 'save-v2', { save: 'first', savedAt: 100, baseSavedAt: null }, token)).statusCode).toBe(200);
    expect((await call('PUT', 'save-v2', { save: 'newer', savedAt: 200, baseSavedAt: 100 }, token)).statusCode).toBe(200);
    expect((await call('PUT', 'save-v2', { save: 'stale', savedAt: 300, baseSavedAt: 100 }, token)).statusCode).toBe(409);
    expect((await call('PUT', 'save-v2', { save: 'empty', savedAt: 400, baseSavedAt: null }, token)).statusCode).toBe(409);
    expect((await call('DELETE', 'save-v2', { baseSavedAt: 100 }, token)).statusCode).toBe(409);
    expect(JSON.parse((await call('GET', 'save-v2', undefined, token)).body)).toMatchObject({ save: 'newer', savedAt: 200 });
    expect((await call('DELETE', 'save-v2', { baseSavedAt: 200 }, token)).statusCode).toBe(200);
    const empty = await call('GET', 'save-v2', undefined, token);
    expect([empty.statusCode, JSON.parse(empty.body)]).toEqual([404, { error: 'none' }]);
    expect((await call('PUT', 'save-v2', { save: 'restart', savedAt: 500, baseSavedAt: null }, token)).statusCode).toBe(200);
  });

  it('v2 не позволяет записать или удалить игру без версии', async () => {
    const token = api.sign({ a: 'required-base', exp: Date.now() + 60_000 });
    expect((await call('PUT', 'save', { save: 'existing', savedAt: 100 }, token)).statusCode).toBe(200);
    expect((await call('PUT', 'save-v2', { save: 'unguarded', savedAt: 200 }, token)).statusCode).toBe(400);
    expect((await call('DELETE', 'save-v2', undefined, token)).statusCode).toBe(400);
    expect((await call('DELETE', 'save-v2', { baseSavedAt: '100' }, token)).statusCode).toBe(400);
    expect(JSON.parse((await call('GET', 'save', undefined, token)).body)).toMatchObject({ save: 'existing' });
  });

  it('только одна из двух параллельных записей одной версии меняет облачную игру', async () => {
    const token = api.sign({ a: 'parallel-test', exp: Date.now() + 60_000 });
    expect((await call('PUT', 'save-v2', { save: 'initial', savedAt: 100, baseSavedAt: null }, token)).statusCode).toBe(200);
    const edits = [
      { save: 'from-first', savedAt: 200, baseSavedAt: 100 },
      { save: 'from-second', savedAt: 300, baseSavedAt: 100 },
    ];
    const results = await Promise.all(edits.map((edit) => call('PUT', 'save-v2', edit, token)));
    expect(results.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    const winner = edits[results.findIndex((r) => r.statusCode === 200)];
    expect(JSON.parse((await call('GET', 'save', undefined, token)).body)).toMatchObject({ save: winner.save, savedAt: winner.savedAt });
  });

  it('приглашения: друг засчитывается один раз, не больше пяти, без входа', async () => {
    const count = async () => JSON.parse((await call('GET', 'invites', undefined, undefined, { ref: 'abc123' })).body).count;
    expect(await count()).toBe(0);
    expect((await call('POST', 'invite', { ref: 'abc123', friend: 'fr0001' })).statusCode).toBe(200);
    await call('POST', 'invite', { ref: 'abc123', friend: 'fr0001' });
    expect(await count()).toBe(1);
    for (let i = 2; i <= 8; i++) await call('POST', 'invite', { ref: 'abc123', friend: `fr000${i}` });
    expect(await count()).toBe(5);
    // Сам себя не пригласишь, мусор в кодах не принимаем
    expect((await call('POST', 'invite', { ref: 'abc123', friend: 'abc123' })).statusCode).toBe(400);
    expect((await call('POST', 'invite', { ref: '../x', friend: 'fr0009' })).statusCode).toBe(400);
  });
});
