import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import { expect, test } from 'vitest';
import { dir, at } from './helpers.mjs';
import { Store } from '../../scripts/social/v2/state-store.mjs';
import { initJournal, openJournal, restoreJournal } from '../../scripts/social/v2/remote/journal.mjs';
import { MockObjectStore } from '../../scripts/social/v2/remote/mock-store.mjs';
import { backup, restoreVault } from '../../scripts/social/v2/backup.mjs';
import { iso, sha } from '../../scripts/social/v2/common.mjs';

const owner = () => ({ runId: 'schedule', attempt: 1, nonce: randomUUID() });
const headKey = 'test/control/head';
const stop = head => ({ stopped: true, by: 'editor', note: 'verified shutdown', commitId: head.commitId });
const lost = () => { throw Object.assign(new Error('reply lost'), { code: 'TIMEOUT' }); };

async function fixture() {
  const f = {};
  const storage = new MockObjectStore({ hook: info => f.hook?.(info) });
  const seed = dir + '/new.sqlite';
  Store.create(seed).close();
  const options = (overrides = {}) => ({
    environment: 'test', storage, key: Buffer.alloc(32, 1), codeSha: 'a'.repeat(40),
    queueDigest: sha('synthetic'), dir: fs.mkdtempSync(dir + '/run-'), clock: () => at, ...overrides,
  });
  const head = await initJournal(options({ initialize: true }), seed);
  return Object.assign(f, { storage, seed, options, head, open: values => openJournal(options(values)) });
}

test('S01 one of two independent clients acquires, loser cannot start work or release', async () => {
  const f = await fixture();
  const sessions = await Promise.all([f.open(), f.open()]);
  const results = await Promise.allSettled(sessions.map(s => s.acquire(owner())));
  expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1);
  const win = results.findIndex(r => r.status === 'fulfilled');
  const winner = sessions[win], loser = sessions[1 - win];
  await expect(loser.transaction(() => {})).rejects.toThrow(/closed/);
  await expect(loser.release()).rejects.toThrow(/closed/);
  expect(winner.head).toMatchObject({ epoch: 1, sequence: 2, fence: 1 });
  const released = await winner.release();
  expect(released.owner).toBeNull();
  const next = await f.open();
  expect(next.head).toEqual(released);
  expect((await next.acquire(owner())).fence).toBe(2);
  expect(fetch).not.toHaveBeenCalled();
});

test('S02 old signed head replayed with a fresh ETag cannot authorize a writer', async () => {
  const f = await fixture();
  const initial = await f.storage.get(headKey);
  const session = await f.open();
  await session.acquire(owner());
  const acquired = await f.storage.get(headKey);
  await f.storage.putIfMatch(headKey, initial.data, acquired.etag);
  await expect(f.open()).rejects.toThrow(/replayed/);
  await expect(session.transaction(() => {})).rejects.toThrow(/changed/);
});

test('S02 history must match the preceding authoritative commit and receipts cannot be rolled back', async () => {
  const f = await fixture();
  const session = await f.open();
  await session.acquire(owner());
  await session.transaction(s => {
    s.deliveries.sent = { status: 'published', receipts: [{ id: 'text-0', remoteId: '42', at: iso(at) }] };
  });
  const previous = session.head.previous.key;
  f.hook = info => {
    if (info.op === 'get' && info.phase === 'after' && info.key === previous) info.data[0] ^= 0x80;
  };
  await expect(f.open()).rejects.toThrow(/previous/);
  f.hook = null;
  await expect(session.transaction(s => { delete s.deliveries.sent; })).rejects.toThrow(/confirmed delivery/);
  expect((await f.open()).read().deliveries.sent.status).toBe('published');
});

test('S04 a missing head never falls back to init, genesis marker also forbids explicit re-init', async () => {
  const f = await fixture();
  const writes = f.storage.stats().puts;
  f.hook = ({ op, key }) => {
    if (op === 'get' && key === headKey) throw Object.assign(new Error('missing'), { status: 404 });
  };
  await expect(f.open()).rejects.toMatchObject({ status: 404 });
  expect(f.storage.stats().puts).toBe(writes);
  await expect(initJournal(f.options(), f.seed)).rejects.toThrow(/initialization/);
  await expect(initJournal(f.options({ initialize: true }), f.seed)).rejects.toMatchObject({ status: 412 });
  expect(f.storage.stats().versions).toBe(writes);
});

test.each([409, 412, 503])('S04 conflict or outage (%s) during CAS poisons the client and never retries', async status => {
  const f = await fixture();
  const session = await f.open();
  const acquired = await session.acquire(owner());
  let writes = 0;
  f.hook = ({ phase, op }) => {
    if (phase === 'before' && op === 'putIfMatch') {
      writes++;
      throw Object.assign(new Error('no proof'), { status });
    }
  };
  await expect(session.transaction(s => { s.paused = true; })).rejects.toMatchObject({ status });
  expect(writes).toBe(1);
  expect(() => session.read()).toThrow(/closed/);
  expect((await f.open()).head).toEqual(acquired);
});

test('S04 hydrate authenticates head, immutable history, checkpoint, namespace, code and queue', async () => {
  const f = await fixture();
  for (const key of [headKey, f.head.checkpoint.key, 'test/history/' + f.head.commitId]) {
    f.hook = info => {
      if (info.op === 'get' && info.phase === 'after' && info.key === key) info.data[0] ^= 0x80;
    };
    await expect(f.open()).rejects.toThrow();
  }
  f.hook = null;
  for (const override of [{ environment: 'other' }, { key: Buffer.alloc(32, 2) },
    { codeSha: 'b'.repeat(40) }, { queueDigest: sha('edited') }, { expected: randomUUID() }]) {
    await expect(f.open(override)).rejects.toThrow();
  }
  const opts = f.options();
  const session = await openJournal(opts);
  expect(session.db).toBeUndefined();
  expect(fs.statSync(opts.dir + '/journal.sqlite').mode & 0o777).toBe(0o600);
  await expect(openJournal(opts)).rejects.toMatchObject({ code: 'EEXIST' });
  await expect(session.transaction(() => {})).rejects.toThrow(/acquired/);
});

test('S04 an out-of-band SQLite edit or a failed local transaction invalidates the session', async () => {
  const f = await fixture();
  const opts = f.options();
  const old = await openJournal(opts);
  const locked = await old.acquire(owner());
  const rogue = new Store(opts.dir + '/journal.sqlite');
  rogue.transaction(s => { s.paused = true; });
  rogue.close();
  await expect(old.transaction(() => {})).rejects.toThrow(/differs/);
  const repair = await f.open();
  expect(repair.read().paused).toBe(false);
  await repair.acquire(owner(), stop(locked));
  const before = repair.head;
  await expect(repair.transaction(s => { s.version = -1; })).rejects.toThrow();
  await expect(repair.release()).rejects.toThrow(/closed/);
  expect((await f.open()).head).toEqual(before);
});

test.each(['before', 'after'])('S06 reply lost %s head CAS, prove exactly own bytes or stop', async phase => {
  const f = await fixture();
  const session = await f.open();
  const acquired = await session.acquire(owner());
  f.hook = info => {
    if (info.op === 'putIfMatch' && info.phase === phase) {
      expect(session.read().paused).toBe(false);
      expect(session.events()).toEqual([]);
      f.hook = null;
      lost();
    }
  };
  const transaction = session.transaction((state, emit) => {
    state.paused = true;
    emit({ type: 'paused', at: iso(at) });
    return 'done';
  });
  if (phase === 'before') {
    await expect(transaction).rejects.toThrow(/prove/);
    await expect(session.assertCurrent()).rejects.toThrow(/closed/);
    const repair = await f.open();
    expect(repair.head).toEqual(acquired);
    await repair.acquire(owner(), stop(acquired));
    expect(repair.read().paused).toBe(false);
  } else {
    await expect(transaction).resolves.toBe('done');
    expect(session.head.commitId).not.toBe(acquired.commitId);
    expect(session.head.sequence).toBe(acquired.sequence + 1);
    expect((await f.open()).read().paused).toBe(true);
    expect((await f.open()).events()).toEqual([{ type: 'paused', at: iso(at) }]);
  }
});

test('S06 losing a CAS acknowledgement and its verification leaves no local success oracle', async () => {
  const f = await fixture();
  const session = await f.open();
  await session.acquire(owner());
  let written = false;
  f.hook = ({ op, phase, key }) => {
    if (op === 'putIfMatch' && phase === 'after') { written = true; lost(); }
    if (written && op === 'get' && key === headKey) lost();
  };
  await expect(session.transaction(s => { s.paused = true; })).rejects.toThrow(/lost/);
  expect(() => session.read()).toThrow(/closed/);
  f.hook = null;
  expect((await f.open()).read().paused).toBe(true);
});

test('S07 no automatic takeover after lease expiry, late old result cannot supersede a verified stop', async () => {
  const f = await fixture();
  const old = await f.open();
  await old.acquire(owner());
  const attempt = randomUUID();
  await old.transaction(s => {
    s.deliveries.test = { status: 'publishing', receipts: [], digest: sha('job'), lease: { until: at - 1, fence: 1 },
      pending: { id: attempt, digest: sha('job'), step: 'wall.post', at: iso(at - 1000), public: true } };
  });
  const proof = stop(old.head);
  for (const invalid of [undefined, { ...proof, stopped: false }, { ...proof, commitId: randomUUID() }]) {
    await expect((await f.open()).acquire(owner(), invalid)).rejects.toThrow(/verified/);
  }
  const repair = await f.open();
  await repair.acquire(owner(), proof);
  const delivery = repair.read().deliveries.test;
  expect(delivery).toMatchObject({ status: 'needs_review', pending: { id: attempt } });
  expect(delivery.lease).toBeUndefined();
  await expect(old.transaction(s => { delete s.deliveries.test.pending; })).rejects.toThrow(/changed/);
  await expect(old.release()).rejects.toThrow(/closed/);
  expect((await f.open()).read().deliveries.test.pending.id).toBe(attempt);
});

test('S10 ordinary hydrate preserves UUID and private transient data while head and checkpoint hide them', async () => {
  const f = await fixture();
  const session = await f.open();
  await session.acquire(owner());
  await session.transaction((s, emit) => {
    s.fence = 4;
    s.lastClock = at;
    s.approvals.synthetic = { digest: sha('job') };
    s.deliveries.test = { status: 'partial', receipts: [{ id: 'save-0', remoteId: 'photo-1_1', at: iso(at) }],
      transient: { 'save-0': 'synthetic_private_key' } };
    emit({ type: 'confirmed', at: iso(at) });
  });
  const head = await session.release();
  expect(head.storeId).toBe(f.head.storeId);
  for (const key of [headKey, head.checkpoint.key]) {
    const { data } = await f.storage.get(key);
    expect(data.includes('synthetic_private_key')).toBe(false);
    expect(data.includes('SQLite format 3')).toBe(false);
  }
  const next = await f.open();
  expect(next.read()).toEqual(session.read());
  expect(next.events()).toEqual(session.events());
  const edited = next.head;
  edited.fence = 0;
  expect(next.head.fence).toBe(head.fence);
});

test('S10 restoring an older .gdv requires a stop and preserves later receipts, pending and notification dedup', async () => {
  const f = await fixture();
  const opts = f.options();
  const session = await openJournal(opts);
  await session.acquire(owner());
  const keyFile = dir + '/vault-key', vault = dir + '/vault';
  fs.writeFileSync(keyFile, 'b'.repeat(64), { mode: 0o600 });
  fs.mkdirSync(vault, { mode: 0o700 });
  const snapshot = await backup({ store: opts.dir + '/journal.sqlite', queue: 'social/v2/examples',
    config: 'social/v2/config.example.json', backup: { dir: vault, keyFile, keepDays: 30 } }, { now: at });
  const attempt = randomUUID();
  await session.transaction((s, emit) => {
    s.deliveries.sent = { status: 'published', receipts: [{ id: 'text-0', remoteId: '42', at: iso(at) }] };
    s.approvals.future = { digest: sha('new') };
    s.deliveries.maybe = { status: 'publishing', receipts: [], digest: sha('job'),
      pending: { id: attempt, digest: sha('job'), step: 'sendPhoto' } };
    s.telegramAlert = { signature: sha('dedup') };
    emit({ type: 'confirmed', at: iso(at) });
  });
  const previous = await session.release();
  const recovered = dir + '/recovered';
  restoreVault(vault + '/' + snapshot.file, keyFile, recovered);
  const db = recovered + '/journal.sqlite';
  const restore = options => restoreJournal(f.options({ expected: previous.commitId, ...options }), db);
  await expect(restore({})).rejects.toThrow(/stop/);
  await expect(restore({ stopped: true, expected: f.head.commitId })).rejects.toThrow(/revision/);
  const jobs = [{ contentId: 'future', key: 'future/test', digest: sha('new'), account: 'test' }];
  const next = await restore({ stopped: true, jobs });
  expect(next.storeId).not.toBe(previous.storeId);
  expect(next.epoch).toBe(previous.epoch + 1);
  expect(next.fence).toBeGreaterThan(previous.fence);
  const s = (await f.open()).read();
  expect(s.paused).toBe(true);
  expect(s.recoveryHold.snapshot).toBe(snapshot.snapshot);
  expect(s.deliveries.sent.status).toBe('published');
  expect(s.deliveries['future/test'].status).toBe('needs_review');
  expect(s.deliveries.maybe).toMatchObject({ status: 'needs_review', pending: { id: attempt } });
  expect(s.telegramAlert).toEqual({ signature: sha('dedup') });
});

test('S12 expiry after staging checkpoint cancels publication of the candidate head', async () => {
  const f = await fixture();
  let active = true;
  const session = await f.open({ guard: () => active });
  const before = await session.acquire(owner());
  f.hook = ({ key, op, phase }) => {
    if (op === 'putIfAbsent' && phase === 'after' && key.includes('/checkpoints/')) active = false;
  };
  await expect(session.transaction(s => { s.paused = true; })).rejects.toThrow(/guard/);
  expect((await f.open()).head).toEqual(before);
});
