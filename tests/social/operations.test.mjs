import fs from 'node:fs';
import { expect, test, vi } from 'vitest';
import { cli } from '../../scripts/social/v2/cli.mjs';
import { iso, sha } from '../../scripts/social/v2/common.mjs';
import { applySnapshot, snapshot } from '../../scripts/social/v2/migrate.mjs';
import { pause, reconcile } from '../../scripts/social/v2/operations.mjs';
import { beat, inspect, watch } from '../../scripts/social/v2/watch.mjs';
import { at, database, dir, fixture } from './helpers.mjs';

test('independent local watcher can detect a dead worker and unavailable disk once', async () => {
  const options = { directory: dir, database: dir + '/test.db', maxAge: 900, state: dir + '/monitor.db' };
  database('monitor.db');
  expect(await watch(options, at)).toEqual({ alert: 'local', health: ['heartbeat_missing', 'database_error'] });
  expect(fs.existsSync(options.database)).toBe(false);
  expect(await watch(options, at)).toEqual({ alert: 'unchanged' });
  database();
  beat(dir, 'ok', at);
  expect((await watch(options, at)).health).toEqual([]);
  expect(inspect(options, at + 901000)).toEqual(['heartbeat_missing']);
  expect(inspect(options, at - 1)).toEqual(['clock_error']);
  beat(dir, 'backup_failed', at, at + 100);
  expect(inspect(options, at)).toEqual(['backup_failed', 'access_expiring']);
  await expect(watch({ ...options, state: options.database }, at)).rejects.toThrow();
  expect(fetch).not.toHaveBeenCalled();
});

function rehearsal() {
  vi.spyOn(Date, 'now').mockReturnValue(at);
  const from = dir + '/legacy';
  fs.cpSync(fixture, from, { recursive: true });
  const store = database();
  const copy = snapshot(from, at);
  applySnapshot(store, copy, dir + '/import', copy.report.hash, at);
  pause(store, true, undefined, at);
  const args = to => ['transition-check', '--store', dir + '/test.db', '--from', from, '--commit', 'fixture', '--switch', to];
  const evidence = dir + '/evidence';
  fs.writeFileSync(evidence, 'offline fixture', { mode: 0o600 });
  const record = async to => {
    const { imported, legacy, ledger } = await cli(args(to));
    return {
      version: 1, to, imported, legacy, ledger, owner: 'operator', approvedAt: iso(at),
      evidenceSha256: sha('offline fixture'), ownerApproved: true, platformsChecked: true, backupVerified: true,
      incomingStopped: true, outgoing: { name: to === 'v2' ? 'v1' : 'v2',
        scheduleDisabled: true, manualDisabled: true, drained: true, rightsRevoked: true },
    };
  };
  const verify = (r, confirm = sha(JSON.stringify(r))) => {
    fs.writeFileSync(dir + '/record', JSON.stringify(r), { mode: 0o600 });
    return cli([...args(r.to), '--record', dir + '/record', '--confirm', confirm, '--evidence', evidence]);
  };
  return { store, from, record, verify, review: (action, remoteId) => reconcile(store, { key: 'legacy-old/legacy-vk' },
    { action, actor: 'operator', note: 'fixture', remoteId }, at) };
}

test('cutover rehearsal refuses uncertain deliveries, parallel publishers, expired approval and ledger drift', async () => {
  const f = rehearsal();
  await expect(f.record('v2')).rejects.toThrow(/unfinished/);
  f.review('absent');
  const r = await f.record('v2');
  for (const k of ['scheduleDisabled', 'manualDisabled', 'drained', 'rightsRevoked']) {
    await expect(f.verify({ ...r, outgoing: { ...r.outgoing, [k]: false } })).rejects.toThrow();
  }
  for (const k of ['ownerApproved', 'incomingStopped', 'backupVerified', 'platformsChecked']) {
    await expect(f.verify({ ...r, [k]: false })).rejects.toThrow();
  }
  await expect(f.verify(r, 'incorrect')).rejects.toThrow();
  await expect(f.verify({ ...r, approvedAt: iso(at - 3600001) })).rejects.toThrow();
  await expect(f.verify({ ...r, evidenceSha256: sha('changed') })).rejects.toThrow();
  const events = f.store.events();
  expect(await f.verify(r)).toEqual({ rehearsal: 'v2', verified: true, productionAllowed: false });
  expect(f.store.events()).toEqual(events);
  pause(f.store, true, undefined, at);
  await expect(f.verify(r)).rejects.toThrow(/stale/);
  fs.appendFileSync(f.from + '/published.json', '\n');
  await expect(f.record('v2')).rejects.toThrow(/delta/);
  expect(fetch).not.toHaveBeenCalled();
});

test('rollback requires compatible v1 journal on a copy, excludes ambiguous work and cannot activate v1', async () => {
  const f = rehearsal();
  const remoteId = 'https://vk.ru/wall-202_87';
  f.review('published', remoteId);
  await expect(f.record('v1')).rejects.toThrow(/receipt/);
  const file = f.from + '/published.json';
  const receipts = JSON.parse(fs.readFileSync(file));
  receipts.old.vk = { at: iso(at), result: remoteId };
  fs.writeFileSync(file, JSON.stringify(receipts));
  const r = await f.record('v1');
  expect(await f.verify(r)).toEqual({ rehearsal: 'v1', verified: true, productionAllowed: false });
  await expect(f.verify({ ...r, outgoing: { ...r.outgoing, rightsRevoked: false } })).rejects.toThrow();
  pause(f.store, false, undefined, at);
  await expect(f.verify(r)).rejects.toThrow(/paused/);
  expect(fetch).not.toHaveBeenCalled();
});
