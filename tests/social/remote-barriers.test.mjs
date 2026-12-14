import fs from 'node:fs';
import { expect, test, vi } from 'vitest';
import { Refusal } from '../../scripts/social/v2/adapters/http.mjs';
import { mockIO } from '../../scripts/social/v2/adapters/mock.mjs';
import { alertTelegram, resolveAlert } from '../../scripts/social/v2/alerts.mjs';
import { dispatch } from '../../scripts/social/v2/dispatcher.mjs';
import { approve } from '../../scripts/social/v2/operations.mjs';
import { at, cfg, database, dir, jobs } from './helpers.mjs';

// Probe the adapter boundary independently of the object storage simulator.
// The provisional SQLite record is deliberately distinct from committed reads.
function fixture(adapter = 'telegram') {
  const [job] = jobs({ adapters: [adapter] });
  const db = database();
  approve(db, job, 'editor', at);
  let committed = db.read();
  const store = {
    read: () => structuredClone(committed),
    assertCurrent: vi.fn(async () => {}),
    guard: vi.fn(),
    async transaction(fn) {
      const seq = db.lastEvent();
      const value = db.transaction(fn);
      if (seq !== db.lastEvent()) await this.verify?.(db.events().at(-1));
      committed = db.read();
      return value;
    },
  };
  const calls = [];
  const io = mockIO({ ...cfg, notifications: true }, dir, {
    alertStoreId: committed.id,
    intercept(url, init, respond) {
      calls.push(new URL(url).pathname.split('/').at(-1));
      return respond();
    },
  });
  const run = options => dispatch({ store, io, load: () => [job], clock: () => at, ...options });
  const alert = () => alertTelegram(store, io, { rows: [] }, () => at);
  return { calls, io, job, run, alert, store };
}

test.each([new Error('lost head'), new Refusal('auth', 0, 27)])(
  'S05: VK read barrier rejection cannot trigger retry, fallback or API classification (%#)', async failure => {
    const f = fixture('vk');
    f.store.assertCurrent.mockResolvedValueOnce().mockRejectedValueOnce(failure);
    await expect(f.run()).rejects.toBe(failure);
    expect(f.calls).toEqual(['groups.getById']);
    expect(f.store.read().deliveries[f.job.key].status).toBe('claimed');
  });

test.each(['deadline', 'abort', 'transport', 'lease', 'digest'])(
  'S05: recheck %s after the committed intent and before a mock effect', async change => {
    const f = fixture();
    let active = true;
    f.store.assertCurrent.mockImplementation(async () => {
      active = false;
      if (change === 'abort') f.io.signal = AbortSignal.abort();
      if (change === 'transport') f.io.fetch = fetch;
      if (change === 'deadline') f.store.guard.mockImplementation(() => { throw new Error('deadline'); });
    });
    await expect(f.run({
      clock: () => !active && change === 'lease' ? at + 61000 : at,
      load: () => !active && change === 'digest' ? [] : [f.job],
    })).rejects.toThrow();
    expect(f.calls).toEqual([]);
    expect(fetch).not.toHaveBeenCalled();
    expect(f.store.read().deliveries[f.job.key].pending.step).toBe('sendPhoto');
  });

test('S05: manual package files cannot precede a remote intent', async () => {
  const f = fixture('manual');
  f.store.verify = async event => {
    if (event.type === 'attempt_started') throw new Error('intent commit failed');
  };
  await expect(f.run()).rejects.toThrow('intent commit failed');
  expect(fs.readdirSync(dir)).toEqual(['test.db']);
});

test('S12: an idle remote pass only commits recovery, not one claim per skipped row', async () => {
  const f = fixture();
  await f.run();
  const writes = vi.spyOn(f.store, 'transaction');
  const report = await f.run({ load: () => [f.job, ...jobs({ edit: m => { m.contentId = 'new'; } })] });
  expect(report.counts).toMatchObject({ published: 1, blocked: 1 });
  expect(writes).toHaveBeenCalledTimes(1);
  expect(f.calls).toEqual(['sendPhoto']);
});

test.each(['alert_started', 'alert_result'])('S09: the %s barrier failure is fatal', async type => {
  const f = fixture();
  f.store.verify = async event => {
    if (event.type === type) throw new Error('alert barrier');
  };
  await expect(f.alert()).rejects.toThrow('alert barrier');
  if (type === 'alert_started') {
    expect(f.calls).toEqual([]);
    return;
  }
  expect(f.store.read().telegramAlert.attempt).toBeTruthy();
  expect(await f.alert()).toBe('needs_review');
  expect(f.calls).toEqual(['sendMessage']);
});

test('S09: the operator must wait for a committed alert resolution', async () => {
  const f = fixture();
  const attempt = 'test-attempt';
  await f.store.transaction(s => { s.telegramAlert = { attempt, until: at }; });
  f.store.verify = async () => { throw new Error('operator barrier'); };
  await expect(resolveAlert(f.store, { attempt, action: 'delivered', by: 'editor' },
    at + 60000)).rejects.toThrow('operator barrier');
  expect(f.store.read().telegramAlert.attempt).toBe(attempt);
});

test('S13: remote dispatch and alerts reject a cloned or replaced transport and direct sinks', async () => {
  const f = fixture();
  await expect(f.run({ io: { ...f.io } })).rejects.toThrow(/mock transport/);
  await expect(f.run({ sink: vi.fn() })).rejects.toThrow(/mock transport/);
  f.io.fetch = fetch;
  await expect(f.run()).rejects.toThrow(/mock transport/);
  await expect(f.alert()).rejects.toThrow(/mismatch/);
  expect(fetch).not.toHaveBeenCalled();
});
