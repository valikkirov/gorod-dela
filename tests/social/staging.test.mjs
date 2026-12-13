import fs from 'node:fs';
import { expect, test, vi } from 'vitest';
import { cli } from '../../scripts/social/v2/cli.mjs';
import { watch } from '../../scripts/social/v2/watch.mjs';
import { dispatch } from '../../scripts/social/v2/dispatcher.mjs';
import { alertTelegram, resolveAlert } from '../../scripts/social/v2/alerts.mjs';
import { approve, pause } from '../../scripts/social/v2/operations.mjs';
import { stagingIO } from '../../scripts/social/v2/adapters/staging.mjs';
import { request } from '../../scripts/social/v2/adapters/http.mjs';
import { loadQueue } from '../../scripts/social/v2/queue.mjs';
import { iso, sha } from '../../scripts/social/v2/common.mjs';
import { at, cfg, database, dir, examples, manifest } from './helpers.mjs';

const secret = 'SYNTHETIC_0123456789_TEST_ONLY';
const write = (file, value) => fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value), { mode: 0o600 });

async function fixture(alerts = false) {
  vi.spyOn(Date, 'now').mockReturnValue(at);
  const credentials = dir + '/credentials';
  const permitFile = dir + '/permit.json';
  const configFile = dir + '/config.json';
  const queue = dir + '/queue';
  const db = dir + '/remote.sqlite';
  const config = structuredClone(cfg);
  delete config.targets['manual-ru'];
  config.targets['telegram-ru-news'].threads = { news: 12 };
  config.notifications = alerts;
  fs.cpSync(examples, queue, { recursive: true });
  fs.chmodSync(queue, 0o700);
  const m = structuredClone(manifest);
  m.targets.pop();
  m.source.type = 'smoke';
  write(queue + '/winter/manifest.json', m);
  write(configFile, config);
  const list = loadQueue(config, queue);
  const { storeId } = await cli(['init', '--store', db, '--profile', 'staging']);
  const store = database('remote.sqlite', null, true);
  approve(store, list[0], 'editor', at);
  const permit = {
    version: 1, environment: 'isolated-test', enabled: true, storeId,
    issuedAt: iso(at - 60000), expiresAt: iso(at + 60000), digests: [list[0].digest],
    targets: {
      'telegram-ru-news': { adapter: 'telegram', chat: -101, botId: 501, thread: 12, keySha256: sha('501:' + secret) },
      'vk-ru-wall': { adapter: 'vk', group: 202, userId: 502, keySha256: sha('vk1.a.' + secret) },
    },
  };
  if (alerts) permit.alerts = { adapter: 'telegram', chat: -303, thread: 0, botId: 503, keySha256: sha('503:' + secret) };
  write(permitFile, permit);
  fs.mkdirSync(credentials, { mode: 0o700 });
  write(credentials + '/telegram-test.token', '501:' + secret);
  write(credentials + '/vk-test.token', 'vk1.a.' + secret);
  if (alerts) write(credentials + '/alerts-test.token', '503:' + secret);
  const calls = [];
  const data = { store, permit, permitFile, config, list, calls, credentials, queue, db };
  const fetchImpl = async (url, init) => {
    const { pathname, origin } = new URL(url);
    const method = pathname.split('/').at(-1);
    const bot = pathname.includes('bot503:') ? 503 : 501;
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : Object.fromEntries(init.body);
    calls.push({ method, origin, bot, init, body });
    const intercepted = data.intercept?.(method, body);
    if (intercepted) return intercepted;
    const ok = result => Response.json({ ok: true, result });
    const vk = response => Response.json({ response });
    switch (method) {
      case 'getMe': return ok({ id: bot, is_bot: true });
      case 'getChat': return ok({ id: body.chat_id, type: 'supergroup', is_forum: true });
      case 'getChatMember': return ok({ status: 'administrator', user: { id: bot } });
      case 'sendMessage':
      case 'sendPhoto': return ok({ message_id: 8, chat: { id: Number(body.chat_id) },
        message_thread_id: Number(body.message_thread_id) });
      case 'users.get': return vk([{ id: 502 }]);
      case 'account.getAppPermissions': return vk(8196);
      case 'groups.getById': return vk({ groups: [{ id: 202, can_post: 1, is_closed: 2, screen_name: 'fixture' }] });
      case 'photos.getWallUploadServer': return vk({ upload_url: 'https://upload.vk.ru/upload' });
      case 'upload': return Response.json({ photo: '[{}]', server: 41, hash: 'synthetic' });
      case 'photos.saveWallPhoto': return vk([{ owner_id: -202, id: 44 }]);
      case 'wall.post': return vk({ post_id: 45 });
      default: throw new Error('unexpected request');
    }
  };
  const io = () => stagingIO({ config, jobs: list, state: store.read(), permitFile, credentials, fetchImpl });
  const args = ['--test', '--adapter', 'staging', '--credentials', credentials, '--permit', permitFile,
    '--config', configFile, '--queue', queue, '--store', db];
  return Object.assign(data, { args, fetchImpl, io, run: () => dispatch({ store, io: io(), load: () => list }) });
}

test('real request construction through intercepted fetch, pinned destinations and read-only health', async () => {
  const f = await fixture();
  vi.mocked(fetch).mockImplementation(f.fetchImpl);
  await expect(cli(['run', ...f.args])).rejects.toThrow();
  await expect(cli(['run', ...f.args, '--confirm-test', '--at', iso(at)])).rejects.toThrow();
  expect(fetch).not.toHaveBeenCalled();
  expect((await cli(['health-read-only', ...f.args])).mock).toBe(false);
  expect(f.calls.map(c => c.method)).toEqual(['getMe', 'getChat', 'getChatMember', 'users.get', 'account.getAppPermissions', 'groups.getById']);
  const result = await cli(['run', ...f.args, '--confirm-test']);
  expect(result.counts.published).toBe(2);
  const telegram = f.calls.find(c => c.method === 'sendPhoto');
  expect(telegram.origin).toBe('https://api.telegram.org');
  expect(telegram.body).toMatchObject({ chat_id: '-101', message_thread_id: '12' });
  const wall = f.calls.find(c => c.method === 'wall.post');
  expect(wall.origin).toBe('https://api.vk.ru');
  expect(wall.body).toMatchObject({ owner_id: '-202', attachments: 'photo-202_44', from_group: '1' });
  expect(f.calls.find(c => c.method === 'upload').body.access_token).toBeUndefined();
  expect(f.calls.every(c => c.init.redirect === 'error' && c.init.credentials === 'omit' && c.init.signal)).toBe(true);
  expect(JSON.stringify([result, f.io(), f.store.read(), f.store.events()])).not.toContain(secret);
  const n = f.calls.length;
  await cli(['run', ...f.args, '--confirm-test']);
  expect(f.calls).toHaveLength(n);
  await expect(cli(['run', '--store', f.db, '--test', '--adapter', 'mock', '--out', dir])).rejects.toThrow(/profile/);
});

test('owner permit cannot be widened by configuration, a new revision or the clock', async () => {
  const f = await fixture();
  for (const edit of [
    p => { p.enabled = false; }, p => { p.environment = 'live'; }, p => { p.storeId = 'other'; },
    p => { p.expiresAt = iso(at); }, p => { p.issuedAt = iso(at + 1); },
    p => { p.expiresAt = iso(at + 86400000); }, p => { p.digests = []; },
    p => { p.targets['telegram-ru-news'].thread = 6; }, p => { p.targets['telegram-ru-news'].chat = -102; },
    p => { p.targets['vk-ru-wall'].group = 999; }, p => { p.targets['vk-ru-wall'].group = '202'; },
    p => { p.targets.extra = {}; }, p => { p.token = secret; },
  ]) {
    const permit = structuredClone(f.permit);
    edit(permit);
    write(f.permitFile, permit);
    expect(f.io).toThrow();
  }
  write(f.permitFile, f.permit);
  f.list[0].sourceType = 'legacy';
  expect(f.io).toThrow();
  expect(f.calls).toHaveLength(0);
});

test('unsafe token file, missing credentials and symlinks are rejected without reading v1 variables', async () => {
  const f = await fixture();
  const token = f.credentials + '/telegram-test.token';
  fs.chmodSync(token, 0o644);
  expect(f.io).toThrow(/permissions/);
  fs.renameSync(token, token + '.old');
  expect(f.io).toThrow();
  fs.symlinkSync(token + '.old', token);
  expect(f.io).toThrow(/symlink/);
  expect(f.calls).toHaveLength(0);
});

test('wire-level checks reject forged chat, topic, group, method and messages fallback', async () => {
  const f = await fixture();
  const io = f.io();
  for (const [i, method, params] of [
    [0, 'sendMessage', { chat_id: -999, message_thread_id: 12 }],
    [0, 'sendMessage', { chat_id: -101 }],
    [0, 'deleteMessage', { chat_id: -101, message_thread_id: 12 }],
    [1, 'wall.post', { owner_id: -999, from_group: 1 }],
    [1, 'photos.saveWallPhoto', { group_id: 999 }],
    [1, 'photos.getMessagesUploadServer', { peer_id: '0' }],
  ]) {
    const job = f.list[i];
    await expect(request({ io, job, before() {} }, { method, params, service: job.adapter, write: true })).rejects.toThrow();
  }
  expect(f.calls).toHaveLength(0);
});

test('public recipients, mismatched identities and a revoked permit stop all writes', async () => {
  const f = await fixture();
  f.intercept = method => {
    if (method === 'getChat') return Response.json({ ok: true, result: { id: -101, type: 'supergroup',
      username: 'public', is_forum: true } });
    if (method === 'groups.getById') return Response.json({ response: { groups: [
      { id: 202, can_post: 1, is_closed: 0, screen_name: 'public' },
    ] } });
  };
  expect((await f.run()).counts.blocked).toBe(2);
  expect(f.calls.map(c => c.method)).toEqual(['getMe', 'getChat', 'users.get', 'account.getAppPermissions', 'groups.getById']);
  const io = f.io();
  write(f.permitFile, { ...f.permit, enabled: false });
  expect(io.assertActive).toThrow(/permit/);
});

test('unexpected bot and VK account are refused before uploading', async () => {
  const f = await fixture();
  f.intercept = method => method === 'getMe'
    ? Response.json({ ok: true, result: { id: 999, is_bot: true } })
    : Response.json({ response: [{ id: 999 }] });
  expect((await f.run()).counts.blocked).toBe(2);
  expect(f.calls.map(c => c.method)).toEqual(['getMe', 'users.get']);
});

test('VK error 27 never switches to an unpinned peer on the network', async () => {
  const f = await fixture();
  f.intercept = method => method === 'photos.getWallUploadServer' ?
    Response.json({ error: { error_code: 27 } }) : null;
  expect((await f.run()).counts).toMatchObject({ published: 1, blocked: 1 });
  expect(f.calls.map(c => c.method)).not.toContain('photos.getMessagesUploadServer');
});

test('dedicated private alert bot sends only counts and deduplicates until recovery', async () => {
  const f = await fixture(true);
  const empty = { rows: [] };
  const io = f.io();
  expect(await alertTelegram(f.store, io, empty)).toBe('sent');
  expect(await alertTelegram(f.store, io, empty)).toBe('unchanged');
  const message = f.calls.find(c => c.method === 'sendMessage');
  expect(message.bot).toBe(503);
  expect(message.body.chat_id).toBe(-303);
  expect(message.body.text).not.toContain('winter-demo');
  pause(f.store, true, undefined, at);
  expect(await alertTelegram(f.store, io, empty)).toBeUndefined();
  expect(f.calls.filter(c => c.method === 'sendMessage')).toHaveLength(1);
  f.permit.alerts.chat = -101;
  write(f.permitFile, f.permit);
  expect(f.io).toThrow(/separate/);
});

test('lost alert response is visible, durable and never retried without an operator', async () => {
  const f = await fixture(true);
  f.intercept = method => { if (method === 'sendMessage') throw new Error('https://api.telegram.org/bot' + secret); };
  const io = f.io();
  await f.run();
  const empty = { rows: [] };
  expect(await alertTelegram(f.store, io, empty)).toBe('needs_review');
  expect(await alertTelegram(f.store, io, empty)).toBe('needs_review');
  const { attempt } = f.store.read().telegramAlert;
  const decision = { attempt, action: 'delivered', by: 'editor' };
  expect(() => resolveAlert(f.store, decision, at)).toThrow();
  resolveAlert(f.store, decision, at + 31000);
  expect(await alertTelegram(f.store, io, empty)).toBe('unchanged');
  expect(f.calls.filter(c => c.method === 'sendMessage')).toHaveLength(1);
  expect(Object.values(f.store.read().deliveries).every(d => d.status === 'published')).toBe(true);
  f.store.export(dir + '/snapshot');
  expect(fs.readFileSync(dir + '/snapshot', 'utf8')).not.toContain(secret);
});

test('restoring quarantines the network store and invalidates the signed-off store identity', async () => {
  const f = await fixture();
  f.store.export(dir + '/snapshot');
  const copy = database('recovered.db', dir + '/snapshot');
  expect(copy.read().paused).toBe(true);
  expect(() => pause(copy, false, undefined, at)).toThrow(/snapshot/);
  expect(() => stagingIO({ config: f.config, jobs: f.list, state: copy.read(),
    permitFile: f.permitFile, credentials: f.credentials, fetchImpl: f.fetchImpl })).toThrow(/store/);
  await expect(dispatch({ store: copy, io: f.io(), load: () => f.list })).rejects.toThrow(/profile/);
  expect(f.calls).toHaveLength(0);
});

test('A09 retry only an absent warning, even if the empty queue has published history', async () => {
  const f = await fixture(true);
  vi.mocked(fetch).mockImplementation(f.fetchImpl);
  await f.run();
  const before = f.store.read().deliveries;
  fs.renameSync(f.queue + '/winter', dir + '/done');
  f.calls.length = 0;
  f.intercept = method => { if (method === 'sendMessage') throw new Error('timeout'); };
  const notify = () => cli(['notify-only', ...f.args, '--confirm-test']);
  expect((await notify()).alert).toBe('needs_review');
  const attempt = f.store.read().telegramAlert.attempt;
  vi.mocked(Date.now).mockReturnValue(at + 31000);
  await cli(['resolve-alert', '--store', f.db, '--attempt', attempt, '--action', 'absent', '--by', 'operator']);
  f.intercept = null;
  expect((await notify()).alert).toBe('sent');
  expect((await notify()).alert).toBe('unchanged');
  expect(f.calls.every(c => c.bot === 503)).toBe(true);
  expect(f.calls.filter(c => c.method === 'sendMessage')).toHaveLength(2);
  expect(f.store.read().deliveries).toEqual(before);
});

test('revoking the permit during a health check prevents the next write', async () => {
  const f = await fixture();
  f.intercept = method => {
    if (method === 'getChatMember') write(f.permitFile, { ...f.permit, enabled: false });
  };
  await f.run();
  expect(f.calls.map(c => c.method)).toEqual(['getMe', 'getChat', 'getChatMember']);
  expect(f.store.events().filter(e => e.type === 'attempt_started')).toHaveLength(0);
});

test('public alert chat is rejected without sending any service message', async () => {
  const f = await fixture(true);
  f.intercept = method => method === 'getChat' ? Response.json({ ok: true, result: {
    id: -303, type: 'supergroup', active_usernames: ['unexpected'],
  } }) : null;
  expect(await alertTelegram(f.store, f.io(), { rows: [] })).toBe('unavailable');
  expect(f.calls.map(c => c.method)).toEqual(['getMe', 'getChat']);
});

test('network exceptions with credentials, post body and alert IDs are not logged or exported', async () => {
  const f = await fixture();
  f.intercept = method => {
    if (method === 'sendPhoto' || method === 'wall.post') throw new Error('https://api.telegram.org/bot' + secret);
  };
  const report = await f.run();
  expect(report.counts.needs_review).toBe(2);
  f.store.export(dir + '/snapshot');
  const serialized = JSON.stringify([report, f.io(), f.store.read(), f.store.events(), fs.readFileSync(dir + '/snapshot', 'utf8')]);
  expect(serialized).not.toContain(secret);
  expect(serialized).not.toContain('api.telegram.org');
  expect(serialized).not.toContain(f.list[0].text);
});

test('A02 a syntactically valid but unapproved key stops the process before any network call', async () => {
  const f = await fixture();
  const io = f.io();
  write(f.credentials + '/vk-test.token', 'vk1.a.' + secret + 'rotated');
  expect(f.io).toThrow(/credential/);
  expect(io.assertActive).toThrow(/credential/);
  expect(f.calls).toHaveLength(0);
});

test('A09 monitor uses a separate alert-only permit when the main database is down', async () => {
  const f = await fixture(true);
  const state = dir + '/watch.db';
  const { storeId } = await cli(['init', '--store', state, '--profile', 'staging']);
  const options = { state, directory: dir, database: dir + '/unavailable.db', maxAge: 900,
    confirmTest: true, permit: f.permitFile, credentials: f.credentials };
  vi.mocked(fetch).mockImplementation(f.fetchImpl);
  await expect(watch(options)).rejects.toThrow();
  expect(fetch).not.toHaveBeenCalled();
  write(f.permitFile, { ...f.permit, storeId, targets: {}, digests: [] });
  expect((await watch(options)).alert).toBe('sent');
  expect((await watch(options)).alert).toBe('unchanged');
  const outgoing = f.calls.filter(c => c.method === 'sendMessage');
  expect(outgoing).toHaveLength(1);
  expect(outgoing[0].bot).toBe(503);
  expect(outgoing[0].body.text).toBe('Нет сигнала от воркера\nЖурнал недоступен');
  expect(fs.existsSync(options.database)).toBe(false);
});

test.each([4, 8192])('A08 VK scope %i alone cannot authorize an upload or a wall post', async mask => {
  const f = await fixture();
  f.intercept = method => method === 'account.getAppPermissions' ? Response.json({ response: mask }) : null;
  expect((await f.run()).counts.blocked).toBe(1);
  expect(f.calls.map(c => c.method)).not.toContain('wall.post');
  expect(f.calls.map(c => c.method)).not.toContain('upload');
});
