import fs from 'node:fs';
import { expect, test } from 'vitest';
import { cli } from '../../scripts/social/v2/cli.mjs';
import { fromLocal, local, sha, utc } from '../../scripts/social/v2/common.mjs';
import { loadQueue } from '../../scripts/social/v2/queue.mjs';
import { media } from '../../scripts/social/v2/media.mjs';
import { plan } from '../../scripts/social/v2/scheduler.mjs';
import { approve } from '../../scripts/social/v2/operations.mjs';
import { adapters } from '../../scripts/social/v2/adapters/index.mjs';
import { at, cfg, database, dir, examples, harness, jobs, manifest } from './helpers.mjs';

test('T01 offline CLI does not initialize or modify the database or examples', async () => {
  const store = database();
  const file = dir + '/test.db';
  const before = sha(fs.readFileSync(file));
  const args = ['--at', '2026-12-20T07:30:00Z', '--store', file];
  expect((await cli(['validate', ...args])).deliveries).toHaveLength(3);
  expect((await cli(['plan', '--dry-run', ...args])).reasons).toEqual({ not_approved: 3 });
  expect(sha(fs.readFileSync(file))).toBe(before);
  expect(store.events()).toHaveLength(0);
  expect(fs.readdirSync(dir)).toEqual(['test.db']);
  expect(fetch).not.toHaveBeenCalled();
  await expect(cli(['run', '--store', file, '--live'])).rejects.toThrow();
  await expect(cli(['run', '--store', file])).rejects.toThrow();
});

test('T01 health uses only the mock and read-only API methods', async () => {
  const h = harness(jobs({ adapters: ['telegram', 'vk'] }));
  for (const job of h.list) {
    await adapters[job.adapter].healthReadOnly({ job, io: h.io, before: write => expect(write).toBe(false) });
  }
  expect(h.calls).toEqual(['getMe', 'getChat', 'getChatMember', 'groups.getById']);
  expect(fetch).not.toHaveBeenCalled();
});

test('T02 reject schema changes, invalid lists, links, thread, destinations and missing files', () => {
  for (const edit of [
    m => { m.schemaVersion = 1; },
    m => { m.targets[0].adapter = 'other'; },
    m => { m.targets[0].thread = 'bad'; },
    m => { m.targets[0].targetId = 'bad'; },
    m => { m.targets[0].typo = true; },
    m => { delete m.targets[0].expiresAt; },
    m => { m.targets.push(m.targets[0]); },
    m => { m.targets[0].assetIds.push('missing'); },
    m => { m.link = 'https://www.gorod-dela.ru.evil.invalid/'; },
    m => { m.link = 'https://x:y@www.gorod-dela.ru/'; },
  ]) expect(() => jobs({ edit })).toThrow();
  fs.cpSync(examples, dir + '/q', { recursive: true });
  fs.renameSync(dir + '/q/winter/tg.md', dir + '/q/winter/missing');
  expect(() => loadQueue(cfg, dir + '/q')).toThrow(/missing/);
  expect(fetch).not.toHaveBeenCalled();
});

test('T03 exact UTC boundaries and IANA Moscow, New York gap and fold', () => {
  const h = harness();
  const [job] = h.list;
  const state = h.store.read();
  state.lastClock = 0;
  const row = now => plan(state, [job], now)[0];
  expect(row(job.start - 1).reason).toBe('future');
  expect(row(job.start).reason).toBe('ready');
  expect(row(job.end - 1).reason).toBe('ready');
  expect(row(job.end).status).toBe('expired');
  expect(local(job.start, 'Europe/Moscow')).toBe('2026-12-20T10:12:00');
  expect(fromLocal('2026-07-01T10:00:00', 'America/New_York')).toBe(utc('2026-07-01T14:00:00Z'));
  for (const t of ['2026-11-01T01:30:00', '2026-03-08T02:30:00']) {
    expect(() => fromLocal(t, 'America/New_York')).toThrow(/ambiguous/);
  }
  expect(() => utc('2026-02-30T00:00:00Z')).toThrow();
  expect(() => plan(h.store.read(), h.list, at - 1)).toThrow(/clock/);
});

test('T04 50 expired/due posts, stable order, interval, per-run and local-day limits', async () => {
  const list = Array.from({ length: 50 }, (_, i) => jobs({ image: false, edit: m => {
    m.contentId = 'post-' + i;
    if (i < 25) m.targets[0].expiresAt = '2026-12-20T09:00:00Z';
  } })[0]).reverse();
  const h = harness(list);
  const p = plan(h.store.read(), list, at);
  expect(p.filter(r => r.reason === 'ready').map(r => r.key)).toEqual(['post-25/telegram-ru-news']);
  expect(p.filter(r => r.status === 'expired')).toHaveLength(25);
  await h.run();
  h.time.now += 7199999;
  await h.run();
  expect(h.calls).toHaveLength(1);
  h.time.now++;
  await h.run();
  h.time.now += 7200000;
  const report = await h.run();
  expect(h.calls).toHaveLength(2);
  expect(report.rows.find(r => r.reason === 'account_limit').nextAttempt).toBe('2026-12-20T21:00:00.000Z');
  h.time.now = utc('2026-12-20T21:00:00Z');
  await h.run();
  expect(h.calls).toHaveLength(3);
});

test('T05 no approval by manifest, wrong account, changed media/text/schedule, draft or cancellation', async () => {
  const h = harness();
  const changed = structuredClone(cfg);
  changed.targets['telegram-ru-news'].chat--;
  for (const list of [
    jobs({ text: 'changed' }), jobs({ config: changed }), jobs({ image: false }),
    jobs({ edit: m => { m.targets[0].scheduledAt = '2026-12-20T07:14:00Z'; } }),
    ...['approved', 'draft', 'cancelled'].map(status => jobs({ edit: m => { m.status = status; } })),
  ]) {
    await h.run({ load: () => list });
    expect(() => approve(h.store, list[0], 'editor', at)).toThrow();
  }
  h.io.bindings['telegram-ru-news'].destination = 'wrong';
  await h.run();
  expect(h.calls).toHaveLength(0);
  expect(h.get().status).toBe('blocked');
});

test('T06 rename manifest and increase revision after success without reposting', async () => {
  fs.cpSync(examples, dir + '/q', { recursive: true });
  const load = () => loadQueue(cfg, dir + '/q').filter(j => j.adapter === 'telegram');
  const h = harness(load());
  await h.run({ load });
  fs.renameSync(dir + '/q/winter/manifest.json', dir + '/q/winter/renamed.json');
  await h.run({ load });
  fs.writeFileSync(dir + '/q/winter/renamed.json', JSON.stringify({ ...manifest, revision: 2 }));
  approve(h.store, load()[0], 'editor', at);
  await h.run({ load });
  expect(h.calls).toEqual(['sendPhoto']);
});

test('T15 reject traversal, symlinks, oversized file and MIME spoofing before any call', () => {
  fs.cpSync(examples, dir + '/q', { recursive: true });
  const root = dir + '/q/winter';
  fs.symlinkSync('tg.md', root + '/shortcut.md');
  for (const textFile of ['../outside.md', '/etc/foo.md', 'shortcut.md', 'https://invalid/demo.md']) {
    const m = structuredClone(manifest);
    m.targets[0].textFile = textFile;
    fs.writeFileSync(root + '/manifest.json', JSON.stringify(m));
    expect(() => loadQueue(cfg, dir + '/q')).toThrow();
  }
  const asset = manifest.assets[0];
  fs.writeFileSync(root + '/' + asset.path, 'not a jpeg');
  expect(() => media(root, asset)).toThrow();
  fs.truncateSync(root + '/' + asset.path, 10000001);
  expect(() => media(root, asset)).toThrow(/size/);
  expect(fetch).not.toHaveBeenCalled();
});

test('T19 production publisher and cron byte-identical to 44c4cc0', () => {
  expect(sha(fs.readFileSync('scripts/social/publish.mjs'))).toBe('b83bbbcc1bda573f32f876c81c5755887ef00fb9786e5b1767d44ed2c09d482d');
  expect(sha(fs.readFileSync('.github/workflows/social.yml'))).toBe('354886915f2f62b162ab1da3c0b1cd771c7b2291139ffb286857639e071c0995');
});

test('T05 approval includes exact image bytes even when the path and dimensions are unchanged', () => {
  fs.cpSync(examples, dir + '/q', { recursive: true });
  const load = () => loadQueue(cfg, dir + '/q');
  const before = load()[0];
  const h = harness([before]);
  fs.appendFileSync(dir + '/q/winter/media/demo.jpg', Buffer.from([0]));
  const after = load()[0];
  expect(after.digest).not.toBe(before.digest);
  expect(plan(h.store.read(), [after], at)[0].reason).toBe('revision_changed');
});

test('T01/T16 CLI approves exact digest, simulates all targets, confirms manual ID and restores offline', async () => {
  const store = dir + '/test.db';
  const args = ['--store', store, '--at', '2026-12-20T09:00:00Z'];
  await cli(['init', '--store', store]);
  const { digest } = (await cli(['validate'])).deliveries[0];
  const approveArgs = ['approve', ...args, '--by', 'editor', '--id', 'winter-demo', '--digest'];
  await expect(cli([...approveArgs, 'bad'])).rejects.toThrow();
  await cli([...approveArgs, digest]);
  const plan = await cli(['plan', '--dry-run', ...args]);
  expect(plan.reasons.ready).toBe(3);
  const run = await cli(['run', '--adapter', 'mock', '--test', '--out', dir, ...args]);
  expect(run.counts).toMatchObject({ approved: 3, manual_ready: 1, published: 2, partial: 0 });
  await cli(['confirm-manual', ...args, '--by', 'editor', '--id', 'winter-demo/manual-ru', '--remote', 'test-123',
    '--note', 'checked mock']);
  await cli(['export', '--store', store, '--out', dir + '/backup']);
  await cli(['restore', '--store', store + '.restored', '--from', dir + '/backup']);
  const status = await cli(['status', '--store', store + '.restored', '--at', '2026-12-20T09:00:00Z']);
  expect(status.counts.published).toBe(3);
  expect(fetch).not.toHaveBeenCalled();
});
