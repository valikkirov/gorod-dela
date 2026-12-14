import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { expect, test } from 'vitest';
import { MockObjectStore, estimate } from '../../scripts/social/v2/remote/mock-store.mjs';
import { runOnce, mockPermit } from '../../scripts/social/v2/remote/runner.mjs';
import { applySnapshot, snapshot } from '../../scripts/social/v2/migrate.mjs';
import { at, cfg, database, dir, examples, fixture, manifest } from './helpers.mjs';

const codeSha = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
const operator = { by: 'editor', note: 'verified fixture' };
const repair = { op: 'repair', stopped: true, ...operator };
const run = { op: 'run' };
const mockTime = () => ({ now: at });

async function scenario({ adapter = 'telegram', image = false, notify = false, legacy = false } = {}) {
  const time = mockTime(), calls = [];
  const handles = {};
  const storage = new MockObjectStore({ hook: event => handles.onStorage?.(event) });
  const opts = { environment: 'mock-eu', key: randomBytes(32), codeSha, storage,
    mirror: new MockObjectStore(), clock: () => time.now,
    onMock: method => { calls.push(method); return handles.onMock?.(method); } };
  const path = dir + '/input';
  if (legacy) {
    const data = snapshot(fixture, time.now);
    applySnapshot(database(), data, path, data.report.hash, time.now);
  } else {
    fs.mkdirSync(path);
    fs.cpSync(examples, path + '/queue', { recursive: true });
    const m = structuredClone(manifest);
    m.targets = m.targets.filter(t => t.adapter === adapter);
    if (!image) {
      m.assets = [];
      for (const t of m.targets) t.assetIds = [];
    }
    fs.writeFileSync(path + '/queue/winter/manifest.json', JSON.stringify(m));
    fs.writeFileSync(path + '/config.json', JSON.stringify({ ...cfg, notifications: notify }));
  }
  const init = { op: 'init', initialize: true, config: path + '/config.json', queue: path + '/queue' };
  const initial = await runOnce(opts, init);
  const status = () => runOnce(opts, { op: 'status' });
  const execute = async (command, extra = {}, revision) => {
    revision ??= (await status()).revision;
    const permit = mockPermit(opts.environment, revision, command, time.now + 60000);
    return runOnce({ ...opts, permit, ...extra }, command);
  };
  const approve = async () => {
    const { materials, revision } = await status();
    return execute({ op: 'approve', id: materials[0].contentId, by: 'editor', digest: materials[0].digest }, {}, revision);
  };
  return { handles, time, storage, opts, status, execute, calls, approve, initial, init };
}

test('S03 immutable data and conditional head only, including races on creation, stale versions and ABA', async () => {
  const api = new MockObjectStore();
  expect(api.put).toBeUndefined();
  expect(api.delete).toBeUndefined();
  const key = 'mock-eu/control/head';
  const data = Buffer.from('one');
  const results = await Promise.allSettled([api.putIfAbsent(key, data), api.putIfAbsent(key, data)]);
  expect(results.filter(x => x.status === 'fulfilled')).toHaveLength(1);
  expect(results.find(x => x.status === 'rejected').reason.status).toBe(412);
  const first = await api.get(key);
  first.data[0] = 0;
  expect((await api.get(key)).data).toEqual(data);
  const second = await api.putIfMatch(key, Buffer.from('two'), first.etag);
  const last = await api.putIfMatch(key, data, second.etag);
  expect(last.etag).not.toBe(first.etag);
  await expect(api.putIfMatch(key, data, first.etag)).rejects.toMatchObject({ status: 412 });
  for (const tag of [undefined, '*', '']) await expect(api.putIfMatch(key, data, tag)).rejects.toThrow();
  const archive = 'mock-eu/archives/closed.gdv';
  const item = await api.putIfAbsent(archive, data);
  await expect(api.putIfMatch(archive, data, item.etag)).rejects.toThrow();
  expect(api.stats().versions).toBe(4);
});

test('S01/S12 competing manual and scheduled runs share a winner, including the repair path', async () => {
  const s = await scenario();
  const { revision } = await s.approve();
  const jobs = await Promise.allSettled(['schedule', 'manual'].map(runId => s.execute(run, { runId }, revision)));
  expect(jobs.filter(j => j.status === 'fulfilled')).toHaveLength(1);
  expect(s.calls).toEqual(['sendMessage']);
  await expect(s.execute(repair)).rejects.toThrow();
  const next = await s.status();
  expect(next.revision.occupied).toBe(false);
  expect(next.counts.published).toBe(1);
  await s.execute(run);
  expect(s.calls).toEqual(['sendMessage']);
});

// A fresh invocation always destroys its local SQLite in finally. This is
// deterministic session loss, not a SIGKILL or a live cloud failure.
test.each([
  ['before intent', 4, 'before', 0, 'scheduled'],
  ['intent committed, before effect', 4, 'after', 0, 'needs_review'],
  ['during effect', 0, 'effect', 1, 'needs_review'],
  ['after response, before result CAS', 5, 'before', 1, 'needs_review'],
  ['result confirmed, before release', 5, 'after', 1, 'published'],
])('S05 session destroyed %s', async (_label, casNumber, phase, callCount, outcome) => {
  const s = await scenario();
  const { revision } = await s.approve();
  const stop = new AbortController();
  let n = 0;
  s.handles.onStorage = event => {
    if (event.op !== 'putIfMatch' || phase !== event.phase || ++n !== casNumber) return;
    if (phase === 'before') throw Object.assign(new Error('simulated outage'), { status: 503 });
    stop.abort();
  };
  if (phase === 'effect') s.handles.onMock = () => stop.abort();
  await expect(s.execute(run, { signal: stop.signal }, revision)).rejects.toThrow();
  expect(s.calls).toHaveLength(callCount);
  s.handles.onStorage = s.handles.onMock = undefined;
  s.time.now += 180000;
  // Even the expired task lease cannot release the owner.
  await expect(s.execute(run)).rejects.toThrow();
  await expect(s.execute({ ...repair, stopped: false })).rejects.toThrow();
  await s.execute(repair);
  expect((await s.status()).rows[0].status).toBe(outcome);
  await s.execute(run);
  expect(s.calls).toHaveLength(outcome === 'scheduled' ? 1 : callCount);
  if (outcome === 'needs_review') {
    const [row] = (await s.status()).rows;
    await s.execute({ op: 'reconcile', id: row.key, ...operator, attemptId: row.attemptId,
      action: 'published', remoteId: '44' });
    await s.execute(run);
    expect(s.calls).toHaveLength(callCount);
  }
  expect(fetch).not.toHaveBeenCalled();
});

test('S02/S07 a late simulated result cannot advance another owner’s journal', async () => {
  const s = await scenario();
  await s.approve();
  const arrived = Promise.withResolvers(), complete = Promise.withResolvers();
  s.handles.onMock = () => { arrived.resolve(); return complete.promise; };
  const first = s.execute(run);
  await arrived.promise;
  const { revision, rows } = await s.status();
  expect(revision.occupied).toBe(true);
  expect(rows[0].attemptId).toBeTruthy();
  await expect(s.execute(run)).rejects.toThrow();
  await s.execute(repair);
  const safe = await s.status();
  complete.resolve();
  await expect(first).rejects.toThrow();
  expect(await s.status()).toEqual(safe);
  expect(safe.counts.needs_review).toBe(1);
  expect(s.calls).toEqual(['sendMessage']);
});

test('S08/S12 invalid digest, pause and cancellation do not publish', async () => {
  const s = await scenario();
  const initial = await s.status();
  await expect(s.execute({ op: 'approve', id: 'winter-demo', by: 'editor', digest: 'bad' })).rejects.toThrow();
  expect((await s.status()).revision).toEqual(initial.revision);
  await s.approve();
  await s.execute({ op: 'pause' });
  await expect(s.execute(run)).rejects.toThrow(/paused/);
  const resume = { op: 'resume' };
  await expect(s.execute(resume, {}, initial.revision)).rejects.toThrow(/revision/);
  await s.execute(resume);
  const target = 'telegram-ru-news';
  await s.execute({ op: 'pause', target });
  expect((await s.execute(run)).counts.blocked).toBe(1);
  await s.execute({ op: 'resume', target });
  await s.execute({ op: 'cancel', id: initial.rows[0].key });
  expect((await s.execute(run)).counts.cancelled).toBe(1);
  expect(s.calls).toEqual([]);
});

test('S08/S12 permission cannot be replaced while a writer is acquiring ownership', async () => {
  const s = await scenario();
  const { revision } = await s.approve();
  const permit = mockPermit(s.opts.environment, revision, run, at + 1000);
  s.handles.onStorage = e => {
    if (e.op === 'putIfMatch' && e.phase === 'after') permit.expiresAt += 60000;
  };
  await expect(s.execute(run, { permit }, revision)).rejects.toThrow(/permit/);
  expect(s.calls).toEqual([]);
  expect((await s.status()).revision.occupied).toBe(true);
});

test('S08 a transaction and its operator acknowledgement wait for the exact remote commit', async () => {
  const s = await scenario();
  let cas = 0;
  s.handles.onStorage = e => {
    if (e.op === 'putIfMatch' && e.phase === 'before' && ++cas === 2) throw new Error('CAS refused');
  };
  await expect(s.approve()).rejects.toThrow();
  const { counts, revision } = await s.status();
  expect(counts.approved).toBe(0);
  expect(revision.occupied).toBe(true);
  await s.execute(repair);
  expect((await s.execute(run)).counts.published).toBe(0);
  expect(s.calls).toEqual([]);
});

test('S08 migrate the synthetic disabled ledger once, do not depend on v1 or retain temporary packages', async () => {
  const s = await scenario({ legacy: true });
  const cmd = { op: 'import', confirm: snapshot(fixture, at).report.hash };
  expect((await s.execute(cmd)).outcome).toBe('imported');
  expect((await s.execute(cmd)).outcome).toBe('already_imported');
  expect((await s.status()).counts).toMatchObject({ published: 1, needs_review: 1 });
  expect(s.calls).toEqual([]);
});

test('S08 manual confirmation is durable across independent sessions', async () => {
  const s = await scenario({ adapter: 'manual' });
  await s.approve();
  expect((await s.execute(run)).counts.manual_ready).toBe(1);
  const { rows } = await s.status();
  await s.execute({ op: 'confirm-manual', id: rows[0].key, ...operator, remoteId: 'fixture' });
  expect((await s.execute(run)).counts.published).toBe(1);
  expect(s.calls).toEqual([]);
});

test.each(['upload', 'photos.saveWallPhoto', 'wall.post'])('S09 remote result CAS lost at VK %s blocks automatic duplicate', async method => {
  const s = await scenario({ adapter: 'vk', image: true });
  await s.approve();
  let breakResult = false;
  s.handles.onMock = m => { if (m === method) breakResult = true; };
  s.handles.onStorage = e => {
    if (breakResult && e.op === 'putIfMatch' && e.phase === 'before') {
      breakResult = false;
      throw new Error('dropped VK result');
    }
  };
  await expect(s.execute(run)).rejects.toThrow();
  const first = s.calls.slice();
  expect(first.at(-1)).toBe(method);
  expect(first.filter(x => x === method)).toHaveLength(1);
  await s.execute(repair);
  expect((await s.execute(run)).counts.needs_review).toBe(1);
  expect(s.calls).toEqual(first);
  expect(fetch).not.toHaveBeenCalled();
}, 20000);

test('S09/S10 VK partial save, protected copy, change of epoch and separate operator recovery', async () => {
  const s = await scenario({ adapter: 'vk', image: true });
  await s.approve();
  s.handles.onMock = method => {
    if (method === 'photos.saveWallPhoto') throw new Error('lost simulated photo reply');
  };
  expect((await s.execute(run)).counts.needs_review).toBe(1);
  expect(s.calls).not.toContain('wall.post');
  const { archive, revision } = await s.execute({ op: 'archive' });
  await expect(s.execute({ op: 'restore', archive, stopped: false })).rejects.toThrow();
  const restored = await s.execute({ op: 'restore', archive, stopped: true });
  expect(restored.revision.epoch).toBe(revision.epoch + 1);
  expect(restored.revision.storeId).not.toBe(revision.storeId);
  const plan = await s.status();
  expect(plan.recovery.snapshot).toBe(restored.snapshot);
  expect(plan.rows[0].completed).toEqual(['upload-0']);
  await expect(s.execute(run)).rejects.toThrow(/paused/);
  await expect(s.execute({ op: 'resume' })).rejects.toThrow(/review/);
  const row = plan.rows[0];
  const reconcile = { op: 'reconcile', id: row.key, ...operator, attemptId: row.attemptId, action: 'absent' };
  await expect(s.execute(reconcile, {}, revision)).rejects.toThrow(/revision/);
  await s.execute(reconcile);
  await s.execute({ op: 'review-restore', snapshot: restored.snapshot, through: s.time.now, ...operator });
  expect((await s.status()).revision.paused).toBe(true);
  await s.execute({ op: 'resume' });
  s.handles.onMock = undefined;
  expect((await s.execute(run)).counts.published).toBe(1);
  await s.execute(run);
  expect(s.calls.filter(m => m === 'upload')).toHaveLength(1);
  expect(s.calls.filter(m => m === 'photos.saveWallPhoto')).toHaveLength(2);
  expect(s.calls.filter(m => m === 'wall.post')).toHaveLength(1);
}, 20000);

test('S09 monitor result commit loss requires explicit alert reconciliation, no post repeated', async () => {
  const s = await scenario({ notify: true });
  const notify = { op: 'notify-only', health: ['heartbeat_missing'] };
  const lost = new AbortController();
  s.handles.onMock = () => lost.abort();
  await expect(s.execute(notify, { signal: lost.signal })).rejects.toThrow();
  s.handles.onMock = undefined;
  await s.execute(repair);
  const { alert } = await s.status();
  expect(alert.status).toBe('needs_review');
  expect((await s.execute(notify)).alert).toBe('needs_review');
  s.time.now += 31000;
  await s.execute({ op: 'resolve-alert', attempt: alert.attempt, by: 'editor', action: 'delivered' });
  expect((await s.execute(notify)).alert).toBe('unchanged');
  expect(s.calls).toEqual(['sendMessage']);
  expect((await s.status()).counts.published).toBe(0);
});

test('S12 expired permit before effect and lost schedule do not create an unsafe catch-up run', async () => {
  const s = await scenario();
  const { revision } = await s.approve();
  const permit = mockPermit(s.opts.environment, revision, run, at + 1000);
  let cas = 0;
  s.handles.onStorage = e => {
    if (e.op === 'putIfMatch' && e.phase === 'after' && ++cas === 4) s.time.now += 1000;
  };
  await expect(s.execute(run, { permit }, revision)).rejects.toThrow(/permit/);
  expect(s.calls).toEqual([]);
  s.time.now += 2 * 86400000;
  await s.execute(repair);
  const { rows } = await s.status();
  await s.execute({ op: 'reconcile', id: rows[0].key, ...operator, attemptId: rows[0].attemptId, action: 'absent' });
  expect((await s.execute(run)).counts.expired).toBe(1);
  expect(s.calls).toEqual([]);
});

test('S12 bounded run, denied operations and read-only reports never acknowledge a mutation', async () => {
  const s = await scenario();
  const initial = s.storage.stats();
  await runOnce(s.opts, { op: 'plan' });
  await s.status();
  await expect(runOnce(s.opts, run)).rejects.toThrow();
  await expect(runOnce(s.opts, { op: 'init', initialize: false })).rejects.toThrow();
  await expect(runOnce(s.opts, s.init)).rejects.toThrow(/provisioned/);
  await expect(runOnce({ ...s.opts, adapter: 'staging' }, run)).rejects.toThrow();
  await expect(runOnce({ ...s.opts, environment: 'production' }, run)).rejects.toThrow();
  await expect(runOnce({ ...s.opts, environment: 'mock-eu2' }, { op: 'status' })).rejects.toMatchObject({ status: 404 });
  expect(s.storage.stats().puts).toBe(initial.puts);
  s.handles.onStorage = () => new Promise(() => {});
  await expect(runOnce({ ...s.opts, timeoutMs: 25 }, { op: 'plan' })).rejects.toThrow(/stopped|deadline/);
  expect(s.calls).toEqual([]);
});

test('S13 demo cannot load a live adapter or accept credentials, output has only public counters', () => {
  const file = 'scripts/social/v2/remote/demo.mjs';
  const env = { ...process.env, TG_BOT_TOKEN: 'unit-test-no-secret', VK_TOKEN: 'unit-test-no-secret' };
  const invoke = args => execFileSync(process.execPath, [file, ...args],
    { encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'pipe'] });
  for (const args of [[], ['init'], ['run', '--new-mock'], ['init', '--new-mock', '--adapter', 'staging']]) {
    expect(() => invoke(args)).toThrow();
  }
  const output = invoke(['init', '--new-mock', '--verify']);
  expect(output).not.toMatch(/unit-test-no-secret|winter-demo|mock-eu|\\.sqlite|\\.gdv|token|photo-|message_id|telegram\\.org|vk\\.ru/i);
  const result = JSON.parse(output);
  expect(result).toMatchObject({ mock: true, paused: true, codeSha, published: 2 });
  expect(result.phases.idle.puts).toBeLessThan(result.phases.active.puts);
  expect(result.phases.status.puts).toBe(0);
}, 25000);

test('S15 measured counters, failed CAS, monthly projection and inclusive budget thresholds', async () => {
  const api = new MockObjectStore();
  const name = 'mock-eu/control/head';
  await api.putIfAbsent(name, Buffer.from('abc'));
  await api.get(name);
  await expect(api.putIfMatch(name, Buffer.from('X'), 'stale')).rejects.toThrow();
  const stats = api.stats();
  expect(stats).toMatchObject({ gets: 1, puts: 2, readBytes: 3, sentBytes: 4, writtenBytes: 3, storedBytes: 3 });
  const model = count => estimate([{ count, stats }], {
    getPerThousand: 0, putPerThousand: 1, storagePerGiB: 0, readPerGiB: 0,
  });
  expect(model(49500)).toMatchObject({ rubles: 99, warning: false, budgetReached: false });
  expect(model(50000)).toMatchObject({ rubles: 100, warning: true, budgetReached: false });
  expect(model(100000)).toMatchObject({ rubles: 200, warning: true, budgetReached: true });
  expect(() => model(-1)).toThrow();
  expect(() => estimate([], { other: Infinity })).toThrow();
});
