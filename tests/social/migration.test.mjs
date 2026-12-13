import fs from 'node:fs';
import { expect, test } from 'vitest';
import { loadConfig, loadQueue } from '../../scripts/social/v2/queue.mjs';
import { applySnapshot, snapshot } from '../../scripts/social/v2/migrate.mjs';
import { cli } from '../../scripts/social/v2/cli.mjs';
import { at, database, dir, fixture } from './helpers.mjs';

test('T13 import twice, preserve legacy confirmations and hold older incomplete records', async () => {
  const store = database();
  const data = snapshot(fixture, at);
  expect(data.report.files).toBe(2);
  expect(data.report.inventory.map(r => r.status)).toEqual(['draft', 'published', 'needs_review']);
  const out = dir + '/result';
  expect(() => applySnapshot(store, data, out, 'wrong', at)).toThrow();
  expect(fs.existsSync(out)).toBe(false);
  expect(applySnapshot(store, data, out, data.report.hash, at)).toBe('imported');
  expect(applySnapshot(store, snapshot(fixture, at), out, data.report.hash, at)).toBe('already_imported');
  expect(store.events()).toHaveLength(3);
  const list = loadQueue(loadConfig(out + '/config.json'), out + '/queue');
  expect(list.map(j => j.status)).toEqual(['draft', 'draft', 'draft']);
  expect(list[1].scheduledAt).toBe('2026-12-01T07:12:00.000Z');
  expect(list[1].thread).toBe('news');
  expect(list[1].assets).toHaveLength(1);
  expect(list[1].text).not.toBe(list[2].text);
  expect(store.read().deliveries[list[1].key].receipts[0].remoteId).toEqual([41]);
  const report = await cli(['run', '--test', '--adapter', 'mock', '--config', out + '/config.json',
    '--queue', out + '/queue', '--store', dir + '/test.db', '--at', '2027-01-10T07:12:00Z']);
  expect(report.counts).toMatchObject({ published: 1, needs_review: 1, draft: 1 });
  expect(store.events()).toHaveLength(3);
  expect(fetch).not.toHaveBeenCalled();
});

test('T13 unknown rename retains orphan fact, explicit mapping recovers stable content ID', () => {
  fs.cpSync(fixture, dir + '/from', { recursive: true });
  const root = dir + '/from';
  fs.renameSync(root + '/queue/old.md', root + '/queue/new.md');
  const report = snapshot(root, at).report;
  expect(report.unmatched).toBe(1);
  expect(report.inventory.find(r => r.legacyId === 'old').status).toBe('published');
  expect(report.inventory.filter(r => r.legacyId === 'new').every(r => r.status === 'needs_review')).toBe(true);
  const mapped = snapshot(root, at, { mapping: { new: 'old' } }).report;
  expect(mapped.unmatched).toBe(0);
  expect(mapped.inventory.find(r => r.targetId === 'legacy-telegram'))
    .toMatchObject({ contentId: 'legacy-old', status: 'published' });
});

test('T13 only fresh confirmations are added under the store lock on a delta', () => {
  const store = database();
  fs.cpSync(fixture, dir + '/from', { recursive: true });
  const root = dir + '/from';
  const data = snapshot(root, at);
  applySnapshot(store, data, dir + '/first', data.report.hash, at);
  const pub = JSON.parse(fs.readFileSync(root + '/published.json'));
  pub.old.vk = { at: '2026-12-19T08:00:00Z', result: 'https://vk.ru/wall-202_99' };
  fs.writeFileSync(root + '/published.json', JSON.stringify(pub));
  const fresh = snapshot(root, at);
  applySnapshot(store, fresh, dir + '/second', fresh.report.hash, at);
  expect(store.read().deliveries['legacy-old/legacy-vk'].status).toBe('published');
});

test('T13 invalid journal, unknown channels/threads, duplicates and missing media fail closed', () => {
  for (const problem of ['journal', 'channel', 'topic', 'duplicate', 'image']) {
    const root = dir + '/' + problem;
    fs.cpSync(fixture, root, { recursive: true });
    const file = root + '/queue/old.md';
    if (problem === 'journal') fs.writeFileSync(root + '/published.json', '{invalid');
    if (problem === 'channel') fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('tg, vk', 'xxx'));
    if (problem === 'topic') fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('news', 'xxx'));
    if (problem === 'duplicate') fs.copyFileSync(file, root + '/queue/other.md');
    if (problem === 'image') fs.renameSync(root + '/img/cover.jpg', root + '/img/missing.jpg');
    expect(() => snapshot(root, at)).toThrow();
  }
});
