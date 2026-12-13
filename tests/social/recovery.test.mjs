import fs from 'node:fs';
import { expect, test, vi } from 'vitest';
import { pause, reconcile } from '../../scripts/social/v2/operations.mjs';
import { backup, verifyBackup } from '../../scripts/social/v2/backup.mjs';
import { cli } from '../../scripts/social/v2/cli.mjs';
import { settings, worker } from '../../scripts/social/v2/worker.mjs';
import { inspect } from '../../scripts/social/v2/watch.mjs';
import { loadConfig, loadQueue } from '../../scripts/social/v2/queue.mjs';
import { at, database, dir, harness, jobs } from './helpers.mjs';

const vk = () => jobs({ adapters: ['vk'] });
const operator = { actor: 'editor', note: 'verified test wall and photos' };

function restore(h) {
  h.store.export(dir + '/snapshot');
  const copy = database('restored.db', dir + '/snapshot');
  expect(copy.read().id).not.toBe(h.store.read().id);
  expect(copy.read().paused).toBe(true);
  pause(copy, false, undefined, at);
  h.io.intercept = null;
  h.calls.length = 0;
  return copy;
}

test('VK crash after upload, partial state without temporary input needs explicit rebuild', async () => {
  const h = harness(vk());
  h.io.intercept = method => { if (method === 'upload') pause(h.store, true, undefined, at); };
  await h.run();
  expect(h.get().transient['upload-0'].fields).toBeTruthy();
  const copy = restore(h);
  expect(fs.readFileSync(dir + '/snapshot', 'utf8')).not.toContain('"photo":"[{}]"');
  expect((await h.run({ store: copy })).rows[0].reason).toBe('verify_vk_media_after_restore');
  expect(h.calls).toEqual([]);
  reconcile(copy, h.list[0], { ...operator, action: 'rebuild-vk' }, at);
  expect(copy.events().at(-1).rebuilt).toEqual([0]);
  await h.run({ store: copy });
  await h.run({ store: copy });
  expect(h.calls.filter(m => m === 'wall.post')).toHaveLength(1);
  expect(h.calls.filter(m => m === 'upload')).toHaveLength(1);
});

test('VK public photo receipt after restore skips all uploading and saving', async () => {
  const h = harness(vk());
  h.io.intercept = method => { if (method === 'photos.saveWallPhoto') pause(h.store, true, undefined, at); };
  await h.run();
  const copy = restore(h);
  expect((await h.run({ store: copy })).counts.published).toBe(1);
  expect(h.calls).toEqual(['groups.getById', 'wall.post']);
});

test('VK lost private access key, keep the unaffected asset and rebuild only index 1', async () => {
  const list = jobs({ adapters: ['vk'], edit: m => {
    m.assets.push({ ...m.assets[0], id: 'another' });
    m.targets[0].assetIds.push('another');
  } });
  const h = harness(list);
  let photos = 0;
  h.io.intercept = method => {
    if (method === 'photos.saveWallPhoto' && ++photos === 2) {
      pause(h.store, true, undefined, at);
      return Response.json({ response: [{ id: 33, owner_id: -202, access_key: 'fixture_key' }] });
    }
  };
  await h.run();
  const first = h.get().receipts[1].remoteId;
  const copy = restore(h);
  expect(fs.readFileSync(dir + '/snapshot', 'utf8')).not.toContain('fixture_key');
  await h.run({ store: copy });
  expect(h.calls).toEqual([]);
  reconcile(copy, h.list[0], { ...operator, action: 'rebuild-vk' }, at);
  expect(copy.events().at(-1).rebuilt).toEqual([1]);
  h.io.intercept = (method, { body }) => {
    if (method === 'wall.post') expect(body.get('attachments').split(',')[0]).toBe(first);
  };
  expect((await h.run({ store: copy })).counts.published).toBe(1);
  expect(h.calls.filter(m => m === 'upload')).toHaveLength(1);
});

test('VK ambiguous wall response and missing private fields cannot be bypassed by rebuild', async () => {
  const h = harness(vk());
  h.io.intercept = method => {
    if (method === 'photos.saveWallPhoto') return Response.json({ response: [
      { id: 11, owner_id: -202, access_key: 'fixture_private' },
    ] });
    if (method === 'wall.post') throw new Error('timeout');
  };
  await h.run();
  const attemptId = h.get().pending.id;
  const copy = restore(h);
  expect(() => reconcile(copy, h.list[0], { ...operator, action: 'rebuild-vk', attemptId }, at)).toThrow();
  expect((await h.run({ store: copy })).counts.needs_review).toBe(1);
  reconcile(copy, h.list[0], { ...operator, action: 'absent', attemptId }, at);
  expect((await h.run({ store: copy })).rows[0].reason).toBe('verify_vk_media_after_restore');
  expect(h.calls).toEqual([]);
  reconcile(copy, h.list[0], { ...operator, action: 'rebuild-vk' }, at);
  await h.run({ store: copy });
  expect(h.calls.filter(m => m === 'wall.post')).toHaveLength(1);
});

test('VK ambiguous photo save resolved as published by the operator never posts again', async () => {
  const h = harness(vk());
  h.io.intercept = method => { if (method === 'photos.saveWallPhoto') throw new Error('timeout'); };
  await h.run();
  const copy = restore(h);
  const attemptId = h.get().pending.id;
  expect((await h.run({ store: copy })).counts.needs_review).toBe(1);
  reconcile(copy, h.list[0], { ...operator, action: 'published', remoteId: '44', attemptId }, at);
  expect((await h.run({ store: copy })).counts.published).toBe(1);
  expect(h.calls).toEqual([]);
});

test('VK lost local transient fields are detected even without export', async () => {
  const h = harness(vk());
  h.io.intercept = method => { if (method === 'upload') pause(h.store, true, undefined, at); };
  await h.run();
  h.store.transaction(s => { delete s.deliveries[h.list[0].key].transient; });
  pause(h.store, false, undefined, at);
  h.calls.length = 0;
  expect((await h.run()).counts.needs_review).toBe(1);
  expect(h.calls).toEqual([]);
});

test('A05/A07 authenticated full restore, incident hold and manual review of stale copy', async () => {
  vi.spyOn(Date, 'now').mockReturnValue(at);
  const { cfg } = workerSettings();
  const h = harness(vk(), database('test.db', null, true));
  h.io.intercept = method => { if (method === 'upload') pause(h.store, true, undefined, at); };
  await h.run();
  const item = await backup(cfg, { now: at });
  const file = cfg.backup.dir + '/' + item.file;
  expect(fs.readFileSync(file).includes(Buffer.from('winter-demo'))).toBe(false);
  expect(verifyBackup(file, cfg.backup.keyFile)).toMatchObject({ verified: true, files: 7 });
  const db = dir + '/new/journal.sqlite';
  const restore = await cli(['restore-vault', '--from', file, '--key-file', cfg.backup.keyFile, '--out', dir + '/new']);
  expect(restore.paused).toBe(true);
  expect(fs.readFileSync(dir + '/new/queue/winter/media/demo.jpg'))
    .toEqual(fs.readFileSync(cfg.queue + '/winter/media/demo.jpg'));
  const copy = database('new/journal.sqlite', null, true);
  expect(copy.read().deliveries[h.list[0].key].transient).toEqual(h.get().transient);
  expect(copy.read().id).not.toBe(h.store.read().id);
  await expect(cli(['resume', '--store', db])).rejects.toThrow(/snapshot/);
  const review = ['review-restore', '--store', db, '--snapshot', item.snapshot, '--by', 'editor', '--note', 'checked'];
  await expect(cli([...review, '--through', '2026-01-01T00:00:00Z'])).rejects.toThrow();
  vi.mocked(Date.now).mockReturnValue(at + 1000);
  await expect(cli([...review, '--through', new Date(at + 1000).toISOString()])).rejects.toThrow();
  reconcile(copy, h.list[0], { ...operator, action: 'absent' }, at + 1000);
  await cli([...review, '--through', new Date(at + 1000).toISOString()]);
  expect(copy.read().paused).toBe(true);
  pause(copy, false, undefined, at);
  h.io.intercept = null;
  h.time.now = at + 1000;
  h.calls.length = 0;
  await h.run({ store: copy });
  expect(h.calls).toEqual(['groups.getById', 'photos.saveWallPhoto', 'groups.getById', 'wall.post']);
});

test('A07 a stale copy preceding a wall post demands review even when no intent had yet been recorded', async () => {
  vi.spyOn(Date, 'now').mockReturnValue(at);
  const { cfg } = workerSettings();
  const list = loadQueue(loadConfig(cfg.config), cfg.queue);
  const h = harness(list, database('test.db', null, true));
  const item = await backup(cfg, { now: at });
  const db = dir + '/new/journal.sqlite';
  await cli(['restore-vault', '--from', cfg.backup.dir + '/' + item.file,
    '--key-file', cfg.backup.keyFile, '--out', dir + '/new']);
  const copy = database('new/journal.sqlite', null, true);
  expect((await h.run({ store: copy })).counts.needs_review).toBe(3);
  const review = ['review-restore', '--store', db, '--snapshot', item.snapshot, '--by', 'editor',
    '--note', 'verified since snapshot', '--through', new Date(at).toISOString()];
  await expect(cli(review)).rejects.toThrow();
  for (const job of list) reconcile(copy, job, { ...operator, action: 'published', remoteId: '44' }, at);
  await cli(review);
  expect(copy.read().paused).toBe(true);
  pause(copy, false, undefined, at);
  expect((await h.run({ store: copy })).counts.published).toBe(3);
  expect(h.calls).toEqual([]);
});

test('A05 wrong key, corrupt archive, missing or broken SQLite fail closed', async () => {
  const { cfg } = workerSettings();
  const item = await backup(cfg);
  const file = cfg.backup.dir + '/' + item.file;
  const wrong = dir + '/wrong.key';
  fs.writeFileSync(wrong, 'b'.repeat(64), { mode: 0o600 });
  expect(() => verifyBackup(file, wrong)).toThrow();
  const raw = fs.readFileSync(file);
  raw[50] ^= 1;
  fs.writeFileSync(file, raw);
  await expect(cli(['restore-vault', '--from', file, '--key-file', cfg.backup.keyFile, '--out', dir + '/bad'])).rejects.toThrow();
  expect(fs.existsSync(dir + '/bad')).toBe(false);
  const absent = dir + '/absent.db';
  await expect(backup({ ...cfg, store: absent })).rejects.toThrow();
  expect(fs.existsSync(absent)).toBe(false);
  fs.writeFileSync(absent, 'bad', { mode: 0o600 });
  await expect(backup({ ...cfg, store: absent })).rejects.toThrow();
});

test('A05 retention is per store, at least 30 days and two verified backups', async () => {
  const { cfg } = workerSettings();
  const days = 86400000;
  const a = await backup(cfg, { now: at });
  expect((await backup(cfg, { now: at + 1, intervalMs: 60000 })).result).toBe('current');
  const b = await backup(cfg, { now: at + 2 * days });
  const foreign = cfg.backup.dir + '/unrelated.gdv';
  fs.writeFileSync(foreign, 'keep');
  await backup(cfg, { now: at + 31 * days });
  expect(fs.existsSync(cfg.backup.dir + '/' + a.file)).toBe(false);
  expect(fs.existsSync(cfg.backup.dir + '/' + b.file)).toBe(true);
  expect(fs.existsSync(foreign)).toBe(true);
});

function workerSettings() {
  database();
  fs.mkdirSync(dir + '/vault', { mode: 0o700 });
  fs.writeFileSync(dir + '/backup.key', 'a'.repeat(64), { mode: 0o600 });
  const cfg = {
    version: 1, intervalSeconds: 30, adapter: 'mock', store: dir + '/test.db', heartbeatDir: dir,
    queue: process.cwd() + '/social/v2/examples', out: dir,
    config: process.cwd() + '/social/v2/config.example.json',
    backup: { dir: dir + '/vault', keyFile: dir + '/backup.key', everySeconds: 60, keepDays: 30 },
  };
  const file = dir + '/worker.json';
  fs.writeFileSync(file, JSON.stringify(cfg), { mode: 0o600 });
  return { cfg, file };
}

test('worker once performs local backup and offline dispatch, rejects unsafe settings', async () => {
  const { cfg, file } = workerSettings();
  const lines = [];
  await worker(settings(file), { once: true, signal: new AbortController().signal, log: r => lines.push(r) });
  expect(lines).toHaveLength(1);
  expect(lines[0].adapter).toBe('mock');
  expect(fs.readdirSync(cfg.backup.dir).filter(f => f.startsWith('social-v2-'))).toHaveLength(1);
  for (const edit of [{ intervalSeconds: 0 }, { intervalSeconds: 1.5 }, { adapter: 'live' },
    { adapter: 'staging' }, { token: 'forbidden' }]) {
    fs.writeFileSync(file, JSON.stringify({ ...cfg, ...edit }));
    expect(() => settings(file)).toThrow();
  }
  expect(fetch).not.toHaveBeenCalled();
});

test('A04 backup failure stops the worker before dispatch and updates the health file', async () => {
  const { cfg } = workerSettings();
  fs.writeFileSync(cfg.backup.keyFile, 'invalid');
  await expect(worker(cfg, { signal: new AbortController().signal, once: true })).rejects.toThrow();
  expect(inspect({ database: cfg.store, directory: dir, maxAge: 900 }, Date.now())).toEqual(['backup_failed']);
  expect(fetch).not.toHaveBeenCalled();
});

test('worker waits after completion, excludes a second process and exits on abort', async () => {
  const { file } = workerSettings();
  const cfg = settings(file);
  const stop = new AbortController();
  const order = [];
  const opts = { signal: stop.signal, log() {}, tick: async () => {
    order.push('tick');
    await expect(worker(cfg, { signal: stop.signal, once: true })).rejects.toThrow(/already running/);
    order.push('done');
  }, wait: async ms => {
    order.push(ms);
    if (order.length === 6) stop.abort();
  } };
  await worker(cfg, opts);
  expect(order).toEqual(['tick', 'done', 30000, 'tick', 'done', 30000]);
  await worker(cfg, { ...opts, once: true, signal: new AbortController().signal });
  expect(order.at(-1)).toBe('done');
});
