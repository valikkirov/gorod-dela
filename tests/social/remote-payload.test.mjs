import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { expect, test } from 'vitest';
import { sha } from '../../scripts/social/v2/common.mjs';
import { pause } from '../../scripts/social/v2/operations.mjs';
import { loadQueue } from '../../scripts/social/v2/queue.mjs';
import { MockObjectStore } from '../../scripts/social/v2/remote/mock-store.mjs';
import { getArchive, getQueue, putArchive, putQueue, rotationPlan } from '../../scripts/social/v2/remote/payload.mjs';
import { at, cfg, cover, database, dir, examples, harness } from './helpers.mjs';

const codeSha = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
const original = { config: 'social/v2/config.example.json', queue: examples };

function options(hook) {
  return {
    codeSha, dir, environment: 'synthetic', key: Buffer.alloc(32, 7), clock: () => at,
    storage: new MockObjectStore({ hook }), mirror: new MockObjectStore(),
  };
}

async function archiveInputs(opts, db = database()) {
  const store = dir + '/test.db';
  const head = {
    codeSha, storeId: db.read().id, epoch: 1, sequence: 4, commitId: randomUUID(),
    queueDigest: await putQueue(opts, original), databaseSha256: sha(fs.readFileSync(store)),
  };
  return { ...original, store, head };
}

test('S08/S13 the encrypted inventory pins exact inputs and deduplicates unchanged media', async () => {
  const writes = new Map();
  const o = options(({ phase, op, key, data }) => {
    if (phase === 'after' && op === 'putIfAbsent') writes.set(key, data);
  });
  const paths = { ...original, queue: dir + '/source' };
  fs.cpSync(examples, paths.queue, { recursive: true });
  const id = await putQueue(o, paths);
  const puts = o.storage.stats().puts;
  expect(await putQueue(o, paths)).toBe(id);
  expect(o.storage.stats().puts).toBe(puts);
  fs.appendFileSync(paths.queue + '/winter/tg.md', ' (edited)');
  expect(await putQueue(o, paths)).not.toBe(id);
  expect(o.storage.stats().puts).toBe(puts + 2); // one text and one manifest
  expect(writes.has('synthetic/media/' + sha(cover.data))).toBe(true);
  for (const [name, data] of writes) {
    expect(name).toMatch(/^synthetic\/(queue\/(files|manifests)|media)\/[a-f0-9]{64}$/);
    for (const value of ['winter-demo', 'news', cover.data, o.key, fs.readFileSync(examples + '/winter/tg.md')]) {
      expect(data.includes(value)).toBe(false);
    }
  }
  const hydrated = await getQueue(o, id);
  expect(fs.readFileSync(hydrated.config)).toEqual(fs.readFileSync(original.config));
  expect(fs.readFileSync(hydrated.queue + '/winter/tg.md')).toEqual(fs.readFileSync(examples + '/winter/tg.md'));
  expect(fs.statSync(hydrated.config).mode & 0o777).toBe(0o600);
  expect(fs.statSync(hydrated.queue).mode & 0o777).toBe(0o700);
  await expect(getQueue(o, id)).rejects.toThrow();
  expect(fetch).not.toHaveBeenCalled();
});

test('S08 a race modifying queue contents invalidates provisioning before publishing its manifest', async () => {
  const queue = dir + '/source';
  fs.cpSync(examples, queue, { recursive: true });
  const writes = [];
  const o = options(({ phase, op, key }) => {
    if (phase !== 'after' || op !== 'putIfAbsent') return;
    if (!writes.length) fs.appendFileSync(queue + '/winter/vk.md', ' (edited)');
    writes.push(key);
  });
  await expect(putQueue(o, { ...original, queue })).rejects.toThrow(/changed/);
  expect(writes.some(k => k.includes('/manifests/'))).toBe(false);
});

test('S04/S13 missing inventory, wrong namespace, wrong key and damaged media cannot hydrate or trigger provisioning', async () => {
  let corrupt = '';
  const o = options(({ op, phase, key, data }) => {
    if (op === 'get' && phase === 'after' && corrupt && key.includes(corrupt)) data[18] ^= 1;
  });
  const digest = await putQueue(o, original);
  const puts = o.storage.stats().puts;
  await expect(getQueue(o, sha('missing'))).rejects.toMatchObject({ status: 404 });
  await expect(getQueue({ ...o, environment: 'other' }, digest)).rejects.toMatchObject({ status: 404 });
  await expect(getQueue({ ...o, key: Buffer.alloc(32) }, digest)).rejects.toThrow();
  corrupt = '/manifests/';
  await expect(getQueue(o, digest)).rejects.toThrow();
  corrupt = '/media/';
  await expect(getQueue(o, digest)).rejects.toThrow();
  expect(o.storage.stats().puts).toBe(puts);
  expect(fetch).not.toHaveBeenCalled();
});

test('S09/S10/S11 independent .gdv survives loss of primary and preserves VK private media plus dedup receipts in quarantine', async () => {
  const o = options();
  const list = loadQueue(cfg, examples).filter(j => j.adapter !== 'manual');
  const h = harness(list);
  h.io.intercept = method => {
    if (method === 'photos.saveWallPhoto') {
      pause(h.store, true, undefined, at);
      return Response.json({ response: [{ id: 44, owner_id: -202, access_key: 'private_fixture' }] });
    }
  };
  await h.run();
  const originalState = h.store.read();
  const inputs = await archiveInputs(o, h.store);
  const ref = await putArchive(o, inputs);
  const primary = await o.storage.get(ref.key);
  const mirror = await o.mirror.get(ref.key);
  expect(mirror.data.equals(primary.data)).toBe(true);
  expect(sha(mirror.data)).toBe(ref.sha256);
  expect(mirror.data.includes('private_fixture')).toBe(false);
  expect(mirror.data.includes(cover.data)).toBe(false);
  const restored = await getArchive({ ...o, storage: new MockObjectStore() }, ref);
  const state = database('recovered/journal.sqlite', null, true).read();
  expect(restored.paused).toBe(true);
  expect(state.recoveryHold.snapshot).toBe(restored.snapshot);
  expect(state.recoveryHold.restoredAt).toBe(new Date(at).toISOString());
  expect(state.id).not.toBe(originalState.id);
  const [telegram, vk] = list.map(j => state.deliveries[j.key]);
  expect(telegram.status).toBe('published');
  expect(telegram.receipts).toEqual(originalState.deliveries[list[0].key].receipts);
  expect(vk.status).toBe('needs_review');
  expect(vk.transient['save-0']).toBe('private_fixture');
  expect(fs.readdirSync(o.dir).filter(s => s.startsWith('.vault-'))).toEqual([]);
  expect(fetch).not.toHaveBeenCalled();
});

test('S11 mismatch, failed replica write, tampering and wrong keys never yield a successful restore', async () => {
  const o = options();
  const inputs = await archiveInputs(o);
  await expect(putArchive({ ...o, mirror: o.storage }, inputs)).rejects.toThrow(/independent/);
  await expect(putArchive(o, { ...inputs, head: { ...inputs.head, databaseSha256: sha('other') } }))
    .rejects.toThrow(/confirmed head/);
  let mode = 'before';
  o.mirror = new MockObjectStore({ hook: ({ op, phase, data }) => {
    if (mode === phase && op === 'putIfAbsent') throw Object.assign(new Error('lost response'), { code: 'TIMEOUT' });
    if (mode === 'corrupt' && op === 'get' && phase === 'after') data[24] ^= 1;
  } });
  await expect(putArchive(o, inputs)).rejects.toMatchObject({ status: 404 });
  mode = 'after';
  const ref = await putArchive(o, inputs);
  await expect(getArchive(o, { ...ref, sequence: 9 })).rejects.toThrow();
  await expect(getArchive({ ...o, key: Buffer.alloc(32) }, ref)).rejects.toThrow();
  await expect(getArchive({ ...o, environment: 'another' }, ref)).rejects.toThrow();
  mode = 'corrupt';
  await expect(getArchive(o, ref)).rejects.toThrow(/archive copy/);
  expect(fs.existsSync(dir + '/recovered')).toBe(false);
  expect(fs.readdirSync(o.dir).filter(s => s.startsWith('.vault-'))).toEqual([]);
});

test('S11 retention plan protects live objects, 30 days, two most recent archives and pinned copies without deletion', async () => {
  const o = options();
  const inputs = await archiveInputs(o);
  const day = 86400000;
  const receipts = [];
  for (let i = 0; i < 4; ++i) {
    receipts.push(await putArchive({ ...o, clock: () => at + i * day }, inputs));
  }
  const [a, b, c, d] = receipts;
  const inventory = [...receipts, d, { key: 'synthetic/control/head' }, { key: 'synthetic/checkpoints/active' },
    { key: 'synthetic/media/active' }, { key: 'other/archives/file.gdv' }];
  const opts = { environment: o.environment, now: at + 40 * day };
  expect(() => rotationPlan(inventory, { ...opts, keepDays: 29 })).toThrow();
  expect(rotationPlan(inventory, { ...opts, now: at + 30 * day })).toEqual([]);
  expect(rotationPlan(inventory, opts)).toEqual([b.key, a.key]);
  expect(rotationPlan(inventory, { ...opts, protectedKeys: [a.key] })).toEqual([b.key]);
  expect(rotationPlan([a, c, c], opts)).toEqual([]);
  expect((await o.mirror.get(a.key)).etag).toBe(a.mirrorEtag);
});

test('S11 oversized database stops before archive creation or replication', async () => {
  const o = options();
  const inputs = await archiveInputs(o);
  const sparse = dir + '/oversized.db';
  fs.writeFileSync(sparse, '', { mode: 0o600 });
  fs.truncateSync(sparse, 128 * 1024 * 1024 + 1);
  await expect(putArchive(o, { ...inputs, store: sparse })).rejects.toThrow(/capacity/);
  expect(o.mirror.stats().puts).toBe(0);
});
