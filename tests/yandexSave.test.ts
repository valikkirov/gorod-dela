import { describe, expect, it, vi } from 'vitest';
import { compressToBase64, decompressFromBase64 } from 'lz-string';
import { YandexSaveSync, type YaPlayerData, type YaSnapshot } from '../src/game/yandexSave';
const key = 'synthetic:save';
const json = (time: number, price: number) => JSON.stringify({ main: { day: 2, time, cash: 311420, seed: 23, price, sales: 19 } });
const validate = (s: string) => { try { return typeof JSON.parse(s).main.price === 'number'; } catch { return false; } };
class Memory {
  data = new Map<string, string>();
  getItem(k: string) { return this.data.get(k) ?? null; }
  setItem(k: string, v: string) { this.data.set(k, v); }
  removeItem(k: string) { this.data.delete(k); }
}
function rig(initial: string | null = null) {
  let remote: YaSnapshot = { save: initial && compressToBase64(initial), savedAt: initial ? 1 : 0 };
  let now = 10000;
  const player: YaPlayerData = {
    getData: vi.fn(async () => ({ ...remote })),
    setData: vi.fn(async (data, flush) => {
      expect(flush).toBe(true);
      remote = data as unknown as YaSnapshot;
    }),
  };
  const device = (storage = new Memory()) => {
    const sync = new YandexSaveSync(player, storage, key, validate, () => {}, () => now, 5000);
    const save = (s: string) => { storage.setItem(key, s); return sync.record(s, true); };
    return { sync, storage, save };
  };
  return { player, device, advance: () => now += 6000, remote: () => remote, replace: (s: YaSnapshot) => remote = s };
}
describe('Yandex cloud, isolated mock SDK', () => {
  it('phone to PC preserves time, price, cash and sales; same-time price change is not discarded', async () => {
    const r = rig(json(2205,160));
    const phone = r.device();
    expect(await phone.sync.start()).toBe(json(2205,160));
    expect(await phone.save(json(2264,150))).toBe(true);
    const pc = r.device();
    expect(await pc.sync.start()).toBe(json(2264,150));
    expect(await pc.save(json(2264,140))).toBe(true);
    expect(await r.device().sync.start()).toBe(json(2264,140));
  });
  it('a stale device cannot replace changed cloud, even with a later local clock', async () => {
    const r = rig(json(2205,160));
    const a = r.device(), b = r.device();
    await a.sync.start(); await b.sync.start();
    await a.save(json(2264,150));
    expect(await b.save(json(2300,160))).toBe(false);
    expect(b.sync.status).toBe('conflict');
    expect(decompressFromBase64(r.remote().save!)).toBe(json(2264,150));
    const review = await b.sync.read();
    expect(await b.sync.installCloud(review,json(2300,160))).toBe(true);
    expect(b.storage.getItem(key + ':ya-before-load')).toBe(json(2300,160));
    expect(await r.device(b.storage).sync.start()).toBe(json(2264,150));
  });
  it('restart with local pending change and same cloud baseline resumes safely', async () => {
    const r = rig(json(2205,160));
    const a = r.device(); await a.sync.start();
    vi.mocked(r.player.setData).mockRejectedValueOnce(Error('offline'));
    expect(await a.save(json(2264,150))).toBe(false);
    expect(a.sync.status).toBe('failed');
    const b = r.device(a.storage);
    expect(await b.sync.start()).toBe(json(2264,150));
    expect(await b.save(json(2264,150))).toBe(true);
  });
  it('checks the cloud on returning to an unchanged open tab', async () => {
    const r = rig(json(2205,160)), pc = r.device(), phone = r.device();
    await pc.sync.start(); await phone.sync.start();
    await phone.save(json(2264,150));
    await pc.sync.recheck();
    expect(pc.sync.status).toBe('conflict');
    expect(await pc.save(json(2205,160))).toBe(false);
    expect(r.player.setData).toHaveBeenCalledTimes(1);
  });
  it('a failed initial read never opens the write path', async () => {
    const r = rig(json(2205,160)), a = r.device();
    vi.mocked(r.player.getData).mockRejectedValueOnce(Error('offline'));
    expect(await a.sync.start()).toBeNull();
    expect(await a.save(json(2264,150))).toBe(false);
    expect(r.player.setData).not.toHaveBeenCalled();
  });
  it('rejects corrupt remote and incomplete metadata', async () => {
    const r = rig(), a = r.device();
    r.replace({ save: 'corrupt', savedAt: 1 });
    await a.sync.start();
    expect(a.sync.status).toBe('unavailable');
    expect(await a.save(json(2264,150))).toBe(false);
    expect(r.player.setData).not.toHaveBeenCalled();
  });
  it('serializes writes, coalesces changes and does not claim pending state is confirmed', async () => {
    const r = rig(json(2205,160)), a = r.device(); await a.sync.start();
    let finish!: () => void;
    vi.mocked(r.player.setData).mockImplementationOnce((data) => new Promise<void>(resolve => {
      finish = () => { r.replace(data as unknown as YaSnapshot); resolve(); };
    }));
    const first = a.save(json(2264,150));
    // Re-read cloud resolves before the delayed write.
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
    const second = a.save(json(2265,140));
    expect(r.player.setData).toHaveBeenCalledTimes(1);
    finish();
    expect(await first).toBe(true);
    expect(await second).toBe(true);
    expect(r.player.setData).toHaveBeenCalledTimes(2);
    expect(await r.device().sync.start()).toBe(json(2265,140));
  });
  it('reset is confirmed and blocks old queued writes', async () => {
    const r = rig(json(2205,160)), a = r.device(); await a.sync.start();
    expect(await a.sync.reset()).toBe(true);
    expect(r.remote().save).toBeNull();
    expect(await a.save(json(2264,150))).toBe(false);
    expect(r.player.setData).toHaveBeenCalledTimes(1);
  });
  it('local storage failure does not mutate cloud', async () => {
    const r = rig(json(2205,160)), a = r.device(); await a.sync.start();
    a.storage.setItem(key, json(2264,150));
    vi.spyOn(a.storage,'setItem').mockImplementation(() => { throw Error('quota'); });
    expect(await a.sync.record(json(2264,150),true)).toBe(false);
    expect(r.player.setData).not.toHaveBeenCalled();
  });
});

import { City } from '../src/sim/city';
import { Simulation } from '../src/sim/simulation';

it('transfers a real kiosk City serialization to another simulated device', async () => {
  const city = new City(new Simulation(23));
  expect(city.main.openCafe('kiosk')).toBe(true);
  const id = city.main.cafe.menu[0].id;
  city.main.setPrice(id, 150);
  city.main.advance(5);
  const snapshot = JSON.stringify(city.serialize());
  let cloud: Record<string, unknown> = {};
  const player: YaPlayerData = {
    getData: async () => ({ ...cloud }),
    setData: async (data, flush) => { expect(flush).toBe(true); cloud = data; },
  };
  const valid = (s: string) => !!City.restore(JSON.parse(s));
  const storage = new Memory();
  const phone = new YandexSaveSync(player, storage, key, valid);
  await phone.start();
  storage.setItem(key, snapshot);
  expect(await phone.record(snapshot, true)).toBe(true);
  const pc = new YandexSaveSync(player, new Memory(), key, valid);
  const copy = City.restore(JSON.parse((await pc.start())!))!;
  expect(copy.main.cafe.item(id).price).toBe(150);
  expect(copy.main.time).toBe(city.main.time);
  expect(copy.main.cash).toBe(city.main.cash);
  expect(copy.main.cafe.premisesId).toBe('kiosk');
});

it('keeps confirmed price on delayed stale read at equal simulation time', async () => {
  const r = rig(json(2264, 160)), stale = r.remote(), a = r.device();
  await a.sync.start();
  expect(await a.save(json(2264, 150))).toBe(true);
  const b = r.device(a.storage);
  vi.mocked(r.player.getData).mockImplementationOnce(async () => {
    await new Promise(resolve => setTimeout(resolve, 10));
    return { ...stale };
  });
  expect(await b.sync.start()).toBe(json(2264, 150));
  expect(b.sync.status).toBe('conflict');
  expect(await b.save(json(2264, 150))).toBe(false);
  expect(await r.device(a.storage).sync.start()).toBe(json(2264, 150));
});

it('does not report success for unchanged local bytes after another device wrote', async () => {
  const r = rig(json(2264, 160)), pc = r.device(), phone = r.device();
  await pc.sync.start();
  await phone.sync.start();
  expect(await phone.save(json(2264, 150))).toBe(true);
  expect(await pc.save(json(2264, 160))).toBe(false);
  expect(pc.sync.status).toBe('conflict');
  expect(await r.device().sync.start()).toBe(json(2264, 150));
});

it('does not silently choose between divergent legacy copies or tied revisions', async () => {
  const r = rig(json(2264, 150)), a = r.device();
  a.storage.setItem(key, json(2205, 160));
  expect(await a.sync.start()).toBe(json(2205, 160));
  expect(a.sync.status).toBe('conflict');
  const b = r.device();
  await b.sync.start();
  r.replace({ save: compressToBase64(json(2264, 160)), savedAt: 1 });
  const restarted = r.device(b.storage);
  expect(await restarted.sync.start()).toBe(json(2264, 150));
  expect(restarted.sync.status).toBe('conflict');
});

describe('explicit Yandex conflict resolution', () => {
  async function conflict() {
    const r = rig(json(2264, 160)), a = r.device();
    await a.sync.start();
    const local = json(2264, 150);
    r.replace({ save: compressToBase64(json(2300, 140)), savedAt: 42 });
    expect(await a.save(local)).toBe(false);
    return { r, a, local, review: await a.sync.read() };
  }
  it('backs up the displaced cloud before uploading and verifies it on a new device', async () => {
    const { r, a, local, review } = await conflict();
    const write = r.player.setData;
    r.player.setData = async (data, flush) => {
      expect(JSON.parse(a.storage.getItem(key + ':ya-before-upload')!)).toEqual(review);
      return write(data, flush);
    };
    expect(await a.sync.resolveConflict('upload', review, local)).toBe(true);
    expect(a.sync.status).toBe('saved');
    expect(await r.device().sync.start()).toBe(local);
    expect(await r.device(a.storage).sync.start()).toBe(local);
  });
  for (const direction of ['upload', 'download'] as const) {
    it(direction + ' refuses a second conflict or changed local city', async () => {
      const { r, a, local, review } = await conflict();
      expect(await a.sync.resolveConflict(direction, review, local, () => false)).toBe(false);
      r.replace({ ...review, savedAt: 43 });
      expect(await a.sync.resolveConflict(direction, review, local)).toBe(false);
      expect(a.sync.status).toBe('conflict');
      expect(a.storage.getItem(key)).toBe(local);
      expect(r.player.setData).not.toHaveBeenCalled();
    });
    it(direction + ' stops when backup storage fails', async () => {
      const { r, a, local, review } = await conflict();
      vi.spyOn(a.storage, 'setItem').mockImplementation(() => { throw Error('quota'); });
      expect(await a.sync.resolveConflict(direction, review, local)).toBe(false);
      expect(r.player.setData).not.toHaveBeenCalled();
      expect(a.storage.getItem(key)).toBe(local);
    });
  }
  it('does not confirm a lost acknowledgement or retry automatically', async () => {
    const { r, a, local, review } = await conflict();
    vi.mocked(r.player.setData).mockRejectedValueOnce(Error('offline'));
    expect(await a.sync.resolveConflict('upload', review, local)).toBe(false);
    expect(a.sync.status).toBe('unavailable');
    expect(await a.save(local)).toBe(false);
    expect(r.player.setData).toHaveBeenCalledTimes(1);
  });
  it('does not trust acknowledged writes with stale readback', async () => {
    const { r, a, local, review } = await conflict();
    vi.mocked(r.player.setData).mockResolvedValueOnce(undefined);
    expect(await a.sync.resolveConflict('upload', review, local)).toBe(false);
    expect(a.sync.status).toBe('conflict');
    expect(await a.save(local)).toBe(false);
  });
});

it('never downloads an empty cloud over a local city', async () => {
  const r = rig(json(2264, 150)), a = r.device();
  const local = (await a.sync.start())!;
  r.replace({ save: null, savedAt: 2 });
  await a.sync.recheck();
  expect(await a.sync.installCloud(r.remote(), local)).toBe(false);
  expect(a.storage.getItem(key)).toBe(local);
  expect(a.sync.status).toBe('conflict');
});

it('refuses to replace a local copy changed in another tab since comparison', async () => {
  const r = rig(json(2264, 150)), a = r.device();
  const local = (await a.sync.start())!;
  r.replace({ save: compressToBase64(json(2300, 140)), savedAt: 2 });
  await a.sync.recheck();
  const compared = a.sync.localSnapshot();
  a.storage.setItem(key, json(2400, 130));
  expect(await a.sync.resolveConflict('download', r.remote(), local, () => true, compared)).toBe(false);
  expect(a.storage.getItem(key)).toBe(json(2400, 130));
});

describe('GD-YA-FIX-005 startup matrix', () => {
  const valid = json(2205,160);
  for (const raw of [null, '', 'broken', valid]) {
    for (const cloud of ['absent','damaged','same','different','offline'] as const) {
      it('local ' + String(raw) + ', SDK ' + cloud, async () => {
        const remote = cloud === 'different' ? json(2205,140) : cloud === 'same' ? valid : null;
        const r = rig(remote), storage = new Memory();
        if (raw !== null) storage.setItem(key,raw);
        if (cloud === 'damaged') r.replace({save:'bad',savedAt:5});
        if (cloud === 'offline') vi.mocked(r.player.getData).mockRejectedValue(Error('offline'));
        const bad = raw !== null && raw !== valid;
        const blocked = bad || cloud === 'damaged' || cloud === 'offline';
        for (let launch=0; launch<2; launch++) {
          const {sync} = r.device(storage);
          const result = await sync.start();
          expect(result).toBe(blocked ? null : raw ?? remote);
          expect(storage.getItem(key)).toBe(raw ?? remote);
          expect(sync.recoveryCloud).toBe(bad && !!remote);
          if (blocked || (raw === valid && cloud === 'different')) {
            expect(sync.status).toBe(blocked ? 'unavailable' : 'conflict');
            expect(await sync.record(valid,true)).toBe(false);
            expect(await sync.reset()).toBe(false);
          }
          expect(r.player.setData).not.toHaveBeenCalled();
        }
      });
    }
  }
  it('refuses a revised or unavailable recovery source', async () => {
    const r = rig(valid), a = r.device();
    a.storage.setItem(key,'broken');
    await a.sync.start();
    expect(await a.sync.verifiedRecovery()).toBe(valid);
    r.replace({save:compressToBase64(valid),savedAt:12});
    expect(await a.sync.verifiedRecovery()).toBeNull();
    vi.mocked(r.player.getData).mockRejectedValueOnce(Error('offline'));
    await expect(a.sync.verifiedRecovery()).rejects.toThrow();
    expect(a.storage.getItem(key)).toBe('broken');
  });
});
