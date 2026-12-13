import fs from 'node:fs';
import { expect, test, vi } from 'vitest';
import { cancel, pause, reconcile } from '../../scripts/social/v2/operations.mjs';
import { notify } from '../../scripts/social/v2/report.mjs';
import { Store } from '../../scripts/social/v2/state-store.mjs';
import { at, database, dir, harness, jobs } from './helpers.mjs';

const long = () => jobs({ text: 'д'.repeat(1100) });
const rateLimit = () => Response.json({ ok: false, error_code: 429, parameters: { retry_after: 2 } },
  { status: 429, headers: { 'Retry-After': '3' } });

test('T07 two SQLite connections contend and old worker cannot proceed after lease loss', async () => {
  const h = harness(long());
  const second = database('test.db', null, true);
  let release, started;
  const wait = new Promise(resolve => { release = resolve; });
  const called = new Promise(resolve => { started = resolve; });
  h.io.intercept = async () => {
    expect(second.events().at(-1).type).toBe('attempt_started');
    started();
    await wait;
  };
  const first = h.run({ leaseMs: 100 });
  await called;
  expect((await h.run({ store: second })).rows[0].status).toBe('publishing');
  h.time.now += 101;
  expect((await h.run({ store: second })).rows[0].status).toBe('needs_review');
  release();
  await first;
  await h.run();
  expect(h.calls).toEqual(['sendPhoto']);
  expect(h.get().pending.step).toBe('sendPhoto');
  expect(h.get().status).toBe('needs_review');
});

test('T07 a lease lost during safe VK preflight fences the old wall.post', async () => {
  const h = harness(jobs({ image: false, adapters: ['vk'] }));
  h.io.intercept = () => { h.time.now += 101; };
  await h.run({ leaseMs: 100 });
  expect(h.calls).toEqual(['groups.getById']);
  h.io.intercept = null;
  await h.run();
  expect(h.calls.filter(m => m === 'wall.post')).toHaveLength(1);
});

test('T08 Telegram photo receipt survives explicit text refusal, only text resumes', async () => {
  const h = harness(long());
  h.io.intercept = method => method === 'sendMessage' ? rateLimit() : undefined;
  expect((await h.run()).counts.partial).toBe(1);
  expect(h.get().receipts[0].remoteId).toEqual([101]);
  h.time.now += 3000;
  h.io.intercept = null;
  await h.run();
  expect(h.calls).toEqual(['sendPhoto', 'sendMessage', 'sendMessage']);
  expect(h.get().status).toBe('published');
  expect(h.get().receipts[1].attempt).toBe(2);
});

test('T09 lost response on second step requires explicit verified ID and attempt', async () => {
  const h = harness(long());
  h.io.intercept = method => {
    if (method === 'sendMessage') throw new Error('timeout');
  };
  const report = await h.run();
  expect(report.counts).toMatchObject({ partial: 1, needs_review: 1 });
  await h.run();
  const options = { action: 'step', actor: 'operator', note: 'checked test channel', remoteId: '102' };
  expect(() => reconcile(h.store, h.list[0], options, at)).toThrow();
  reconcile(h.store, h.list[0], { ...options, attemptId: report.rows[0].attemptId }, at);
  await h.run();
  expect(h.calls).toEqual(['sendPhoto', 'sendMessage']);
  expect(h.get().status).toBe('published');
});

test('T09 explicit absence, never a lease alone, allows a new attempt', async () => {
  const h = harness();
  h.io.intercept = () => { throw new Error('timeout'); };
  await h.run();
  h.io.intercept = null;
  h.time.now += 3600000;
  await h.run();
  expect(h.calls).toHaveLength(1);
  reconcile(h.store, h.list[0], {
    action: 'absent', actor: 'operator', note: 'checked platform', attemptId: h.get().pending.id,
  }, h.time.now);
  await h.run();
  expect(h.calls).toHaveLength(2);
  expect(h.get().status).toBe('published');
});

test('T10 SQLite fails before intent or while committing a result, second destination stops', async () => {
  const h = harness(jobs({ adapters: ['telegram', 'vk'] }));
  const real = h.store.transaction.bind(h.store);
  let failBefore = true;
  vi.spyOn(h.store, 'transaction').mockImplementation(fn => real((s, emit) => fn(s, event => {
    emit(event);
    if (event.type === (failBefore ? 'attempt_started' : 'confirmed')) throw new Error('disk full');
  })));
  await expect(h.run()).rejects.toThrow(/disk full/);
  expect(h.calls).toHaveLength(0);
  failBefore = false;
  h.time.now += 61000;
  await expect(h.run()).rejects.toThrow(/disk full/);
  expect(h.calls).toEqual(['sendPhoto']);
  const restored = database('test.db', null, true);
  h.time.now += 61000;
  const report = await h.run({ store: restored, load: () => [h.list[0]] });
  expect(report.counts.needs_review).toBe(1);
  expect(h.calls).toHaveLength(1);
});

test('T10 damaged store and corrupt backup do not initialize a clean state', () => {
  fs.writeFileSync(dir + '/bad', 'broken');
  expect(() => new Store(dir + '/bad')).toThrow();
  expect(() => database('copy.db', dir + '/bad')).toThrow();
  expect(fs.existsSync(dir + '/copy.db')).toBe(false);
});

test('T11 retry delay honors API and Retry-After, stops after three attempts', async () => {
  const h = harness();
  h.io.intercept = rateLimit;
  await h.run();
  expect(h.get().next).toBe(at + 3000);
  h.time.now += 2999;
  await h.run();
  expect(h.calls).toHaveLength(1);
  h.time.now++;
  await h.run();
  h.time.now += 3000;
  await h.run();
  h.time.now += 30000;
  await h.run();
  expect(h.get().status).toBe('blocked');
  expect(h.calls).toHaveLength(3);
});

test('T11 auth pauses only affected target, private alert deduplicates and failure is isolated', async () => {
  const h = harness();
  h.io.intercept = () => Response.json({ ok: false, error_code: 401 }, { status: 401 });
  const sink = vi.fn().mockRejectedValueOnce(new Error('offline'));
  await h.run({ sink });
  expect(h.store.read().pauses[h.list[0].targetId]).toBe(true);
  await h.run({ sink });
  await h.run({ sink });
  expect(sink).toHaveBeenCalledTimes(2);
  expect(h.calls).toHaveLength(1);
  expect(h.get().status).toBe('blocked');
  await notify(h.store, { rows: [] }, sink);
  await notify(h.store, { rows: [] }, sink);
  expect(sink).toHaveBeenCalledTimes(3);
});

test.each([() => new Response('', { status: 503 }), () => Response.json({ ok: true, result: {} }),
  () => new Response('invalid JSON')])('T11 unexpected write response is ambiguous (%#)', async response => {
  const h = harness();
  h.io.intercept = response;
  await h.run();
  await h.run();
  expect(h.get().status).toBe('needs_review');
  expect(h.calls).toHaveLength(1);
});

test('T14 pause before claim and during request preserves the receipt, resume only pending text', async () => {
  const h = harness(long());
  pause(h.store, true, undefined, at);
  await h.run();
  pause(h.store, false, undefined, at);
  pause(h.store, true, h.list[0].targetId, at);
  await h.run();
  expect(h.calls).toHaveLength(0);
  pause(h.store, false, h.list[0].targetId, at);
  h.io.intercept = () => pause(h.store, true, undefined, at);
  await h.run();
  expect(h.calls).toEqual(['sendPhoto']);
  expect(h.get().receipts).toHaveLength(1);
  pause(h.store, false, undefined, at);
  h.io.intercept = null;
  await h.run();
  expect(h.calls).toEqual(['sendPhoto', 'sendMessage']);
});

test('T14 cancel in flight never deletes already accepted media', async () => {
  const h = harness(long());
  h.io.intercept = () => cancel(h.store, h.list[0], at);
  await h.run();
  await h.run();
  expect(h.get().status).toBe('cancelled');
  expect(h.get().receipts).toHaveLength(1);
  expect(h.calls).toEqual(['sendPhoto']);
});

test('T14 re-read approval and expiration at every step', async () => {
  const h = harness(long());
  h.io.intercept = () => { h.time.now = h.list[0].end; };
  expect((await h.run()).counts.expired).toBe(1);
  expect(h.calls).toEqual(['sendPhoto']);
});

test('T15 token in upstream exception and post text are absent from logs, reports and backups', async () => {
  const h = harness(jobs({ text: 'PRIVATE_POST' }));
  h.io.intercept = () => { throw new Error('https://api.telegram.org/bot123:SECRET/'); };
  const report = await h.run();
  h.store.export(dir + '/backup');
  expect(JSON.stringify([report, h.store.events(), fs.readFileSync(dir + '/backup', 'utf8')]))
    .not.toMatch(/SECRET|PRIVATE_POST|api.telegram.org/);
});

test('T18 independent backup restores a success and an unresolved write without retries', async () => {
  const h = harness(jobs({ adapters: ['telegram', 'vk'] }));
  h.io.intercept = method => { if (method === 'wall.post') throw new Error('timeout'); };
  await h.run();
  const before = [...h.calls];
  const backup = dir + '/backup';
  h.store.export(backup);
  const copy = database('restore.db', backup);
  const report = await h.run({ store: copy });
  expect(report.counts).toMatchObject({ published: 1, needs_review: 1 });
  expect(copy.events()).toEqual(h.store.events());
  expect(copy.read().deliveries[h.list[1].key].transient).toBeUndefined();
  expect(h.calls).toEqual(before);
  expect(() => Store.create(dir + '/restore.db', backup)).toThrow();
});

test('T04 ambiguous public delivery consumes capacity on its account', async () => {
  const h = harness([...jobs(), ...jobs({ edit: m => { m.contentId = 'z-next'; } })]);
  h.io.intercept = () => { throw new Error('response lost'); };
  await h.run();
  const report = await h.run();
  expect(report.rows.map(r => r.reason)).toEqual(['unknown', 'account_limit']);
  expect(h.calls).toHaveLength(1);
});

test('T14 a changed digest between media and text stops the second write', async () => {
  const h = harness(long());
  const changed = jobs({ text: 'new' });
  let edit = false;
  h.io.intercept = () => { edit = true; };
  const report = await h.run({ load: () => edit ? changed : h.list });
  expect(report.rows[0].reason).toBe('partial_revision_changed');
  expect(h.calls).toEqual(['sendPhoto']);
});
