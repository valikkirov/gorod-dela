// Аккаунты игроков и облачное сохранение. Yandex Cloud Function (Node.js 22), без зависимостей.
// Аккаунт — свой id; вход в него — Telegram (позже почта, ВК): accounts/tg/<id telegram> → id аккаунта.
// Хранилище — закрытый бакет Object Storage (BUCKET), доступ — IAM-токеном сервисного аккаунта функции.
//
// Запросы (?action=…):
//   POST auth  {initData} из Telegram Mini App или {tg: {...}} из входа на сайте → {token, name}
//   GET  save  → {save, savedAt, day} или 404
//   PUT  save  {save, savedAt, day, baseSavedAt?} → {ok}; прежнее сохранение остаётся копией saves/<id>.prev.json
//   DELETE save {baseSavedAt?} → {ok}
//   save-v2 повторяет save, но требует baseSavedAt (null или число) для PUT и DELETE.
//   POST invite {ref, friend} — друг по ссылке игрока ref открыл первое заведение (без входа) → {ok, count}
//   GET  invites&ref=<id> → {count}: сколько друзей игрока открыли заведение (не больше MAX_FRIENDS)
// Токен сессии — подпись HMAC, ключ выводится из токена бота: отдельный секрет не нужен.
'use strict';
const crypto = require('node:crypto');

const BOT = process.env.TG_BOT_TOKEN ?? '';
const BUCKET = process.env.BUCKET ?? 'gorod-dela-saves';
const S3 = 'https://storage.yandexcloud.net';
const ORIGINS = [
  'https://gorod-dela.ru',
  'https://www.gorod-dela.ru',
  'https://gorod-dela-play.website.yandexcloud.net',
  'http://localhost:5199',
  'http://localhost:5173',
];
const MAX_SAVE = 2_000_000;
const SESSION_DAYS = 180;

const hmac = (key, data) => crypto.createHmac('sha256', key).update(data).digest();
const SESSION_KEY = hmac('gorod-dela-session', BOT);

function sign(payload) {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${body}.${hmac(SESSION_KEY, body).toString('base64url')}`;
}

function verifyToken(token) {
  const [body, sig] = String(token ?? '').split('.');
  if (!body || !sig) return null;
  const want = hmac(SESSION_KEY, body);
  const got = Buffer.from(sig, 'base64url');
  if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) return null;
  const p = JSON.parse(Buffer.from(body, 'base64url').toString());
  return p.exp > Date.now() ? p : null;
}

const safeEqualHex = (a, b) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
const fresh = (authDate) => Date.now() / 1000 - Number(authDate) < 86_400;

/** Данные запуска Mini App: подпись ключом HMAC("WebAppData", токен бота) */
function telegramFromInitData(initData) {
  const params = new URLSearchParams(initData);
  const hash = params.get('hash') ?? '';
  params.delete('hash');
  const check = [...params.entries()].map(([k, v]) => `${k}=${v}`).sort().join('\n');
  const want = hmac(hmac('WebAppData', BOT), check).toString('hex');
  if (!/^[0-9a-f]{64}$/.test(hash) || !safeEqualHex(hash, want) || !fresh(params.get('auth_date'))) return null;
  const user = JSON.parse(params.get('user') ?? 'null');
  return user?.id ? { id: user.id, name: [user.first_name, user.last_name].filter(Boolean).join(' '), username: user.username ?? null } : null;
}

/** Вход через Telegram на сайте (oauth.telegram.org): подпись ключом SHA256(токен бота) */
function telegramFromWidget(tg) {
  const { hash, ...fields } = tg ?? {};
  const check = Object.keys(fields).sort().map((k) => `${k}=${fields[k]}`).join('\n');
  const want = hmac(crypto.createHash('sha256').update(BOT).digest(), check).toString('hex');
  if (typeof hash !== 'string' || !/^[0-9a-f]{64}$/.test(hash) || !safeEqualHex(hash, want) || !fresh(fields.auth_date)) return null;
  return { id: fields.id, name: [fields.first_name, fields.last_name].filter(Boolean).join(' '), username: fields.username ?? null };
}

// ——— Хранилище ———
let iam = '';
class SaveConflict extends Error {}

async function objectRequest(method, key, body, conditions) {
  const res = await fetch(`${S3}/${BUCKET}/${key}`, {
    method,
    headers: { 'X-YaCloud-SubjectToken': iam, ...(body ? { 'content-type': 'application/json' } : {}), ...conditions },
    body,
  });
  if (method === 'GET' && res.status === 404) return null;
  if (conditions && (res.status === 409 || res.status === 412)) throw new SaveConflict();
  if (!res.ok) throw new Error(`storage ${method} ${res.status}`);
  return res;
}

async function s3(method, key, body, conditions) {
  const res = await objectRequest(method, key, body, conditions);
  return method === 'GET' ? res?.json() ?? null : true;
}

async function readSave(key) {
  const res = await objectRequest('GET', key);
  if (!res) return { save: null, etag: null };
  const etag = res.headers.get('etag');
  if (!etag) throw new Error('Storage did not return a save ETag');
  const data = await res.json();
  return { save: data.deleted === true ? null : data, etag };
}

async function updateSave(key, previous, next) {
  const conditions = previous.etag ? { 'If-Match': previous.etag } : { 'If-None-Match': '*' };
  await s3('PUT', key, JSON.stringify(next), conditions);
  const old = previous.save;
  if (old && (next.deleted || !old.day || old.day !== next.day)) {
    try { await s3('PUT', key.replace(/\.json$/, '.prev.json'), JSON.stringify(old)); } catch (e) { console.error(e); }
  }
}

async function accountFor(tg) {
  const link = await s3('GET', `accounts/tg/${tg.id}.json`);
  if (link) {
    await s3('PUT', `accounts/${link.id}.json`, JSON.stringify({ id: link.id, tg, seen: Date.now() }));
    return link.id;
  }
  const id = crypto.randomUUID();
  await s3('PUT', `accounts/${id}.json`, JSON.stringify({ id, tg, created: Date.now(), seen: Date.now() }));
  await s3('PUT', `accounts/tg/${tg.id}.json`, JSON.stringify({ id }));
  return id;
}

// ——— Приглашения друзей: invites/<ref>.json = {friends: [id друга…]} ———
// Награда — только украшение зала, поэтому без входа: id — случайные коды устройств из ссылок
const MAX_FRIENDS = 5;
const CODE = /^[a-z0-9]{6,32}$/;

async function addFriend(ref, friend) {
  const key = `invites/${ref}.json`;
  const data = (await s3('GET', key)) ?? { friends: [] };
  const friends = Array.isArray(data.friends) ? data.friends : [];
  if (!friends.includes(friend) && friends.length < MAX_FRIENDS) {
    friends.push(friend);
    await s3('PUT', key, JSON.stringify({ friends, updated: Date.now() }));
  }
  return friends.length;
}

async function friendsOf(ref) {
  const data = await s3('GET', `invites/${ref}.json`);
  return Array.isArray(data?.friends) ? Math.min(MAX_FRIENDS, data.friends.length) : 0;
}

// ——— Обработчик ———
function reply(origin, status, data) {
  return {
    statusCode: status,
    headers: {
      'content-type': 'application/json',
      'access-control-allow-origin': origin,
      'access-control-allow-headers': 'authorization, content-type',
      'access-control-allow-methods': 'GET, PUT, POST, DELETE, OPTIONS',
      'access-control-max-age': '86400',
      vary: 'origin',
    },
    body: JSON.stringify(data),
  };
}

async function handler(event, context) {
  const h = Object.fromEntries(Object.entries(event.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]));
  const origin = ORIGINS.includes(h.origin) ? h.origin : ORIGINS[1];
  const method = event.httpMethod;
  if (method === 'OPTIONS') return reply(origin, 204, {});
  iam = context?.token?.access_token ?? '';
  const action = event.queryStringParameters?.action;
  const saveV2 = action === 'save-v2';
  const saves = action === 'save' || saveV2;
  if ((action === 'auth' || saves) && !BOT) return reply(origin, 503, { error: 'server' });
  const raw = event.isBase64Encoded ? Buffer.from(event.body ?? '', 'base64').toString() : (event.body ?? '');
  if (raw.length > MAX_SAVE) return reply(origin, 413, { error: 'too-big' });
  try {
    if (action === 'auth' && method === 'POST') {
      const body = JSON.parse(raw || '{}');
      const tg = body.initData ? telegramFromInitData(body.initData) : telegramFromWidget(body.tg);
      if (!tg) return reply(origin, 401, { error: 'bad-signature' });
      const id = await accountFor(tg);
      return reply(origin, 200, { token: sign({ a: id, exp: Date.now() + SESSION_DAYS * 86_400_000 }), name: tg.username ? `@${tg.username}` : tg.name });
    }
    if (action === 'invite' && method === 'POST') {
      const { ref, friend } = JSON.parse(raw || '{}');
      if (!CODE.test(String(ref)) || !CODE.test(String(friend)) || ref === friend) return reply(origin, 400, { error: 'bad-code' });
      return reply(origin, 200, { ok: true, count: await addFriend(ref, friend) });
    }
    if (action === 'invites' && method === 'GET') {
      const ref = String(event.queryStringParameters?.ref ?? '');
      if (!CODE.test(ref)) return reply(origin, 400, { error: 'bad-code' });
      return reply(origin, 200, { count: await friendsOf(ref) });
    }
    const session = verifyToken((h.authorization ?? '').replace(/^Bearer /, ''));
    if (!session) return reply(origin, 401, { error: 'no-session' });
    const key = `saves/${session.a}.json`;
    if (saves && method === 'GET') {
      const { save } = await readSave(key);
      return save ? reply(origin, 200, save) : reply(origin, 404, { error: 'none' });
    }
    if (saves && (method === 'PUT' || method === 'DELETE')) {
      const body = JSON.parse(raw || '{}');
      if (!body || typeof body !== 'object' || Array.isArray(body)) return reply(origin, 400, { error: 'bad-save' });
      const guarded = Object.hasOwn(body, 'baseSavedAt');
      if (saveV2 && body.baseSavedAt !== null && !Number.isFinite(body.baseSavedAt)) {
        return reply(origin, 400, { error: 'bad-base' });
      }
      if (method === 'PUT' && (typeof body.save !== 'string' || !Number.isFinite(body.savedAt))) {
        return reply(origin, 400, { error: 'bad-save' });
      }
      const previous = await readSave(key);
      const old = previous.save;
      if (guarded && body.baseSavedAt !== (old?.savedAt ?? null)) {
        return reply(origin, 409, { error: 'conflict' });
      }
      if (method === 'DELETE') {
        // Отсутствие игры записывается условным PUT, чтобы сброс не стёр запись другого устройства.
        if (old) await updateSave(key, previous, { deleted: true });
        return reply(origin, 200, { ok: true });
      }
      if (old && (old.savedAt > body.savedAt || (guarded && old.savedAt === body.savedAt))) {
        return reply(origin, 409, { error: 'older', savedAt: old.savedAt });
      }
      await updateSave(key, previous, { save: body.save, savedAt: body.savedAt, day: Number(body.day) || 0 });
      return reply(origin, 200, { ok: true });
    }
    return reply(origin, 404, { error: 'unknown' });
  } catch (e) {
    if (e instanceof SaveConflict) return reply(origin, 409, { error: 'conflict' });
    console.error(e);
    return reply(origin, 500, { error: 'server' });
  }
}

module.exports = { handler, telegramFromInitData, telegramFromWidget, sign, verifyToken };
