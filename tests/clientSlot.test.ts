import { afterEach, expect, it, vi } from 'vitest';
import { compressToBase64 } from 'lz-string';
import { City } from '../src/sim/city';
import { Simulation } from '../src/sim/simulation';
import { ClientSlot } from '../src/game/clientSlot';
import { WebReplica } from '../src/game/webReplica';
import { vkBackup } from '../src/game/vkBackup';
import { SAVE_KEY as key, SAVE_NS } from '../src/game/vkQa';

const city = new City(new Simulation(1));
city.main.openCafe('kiosk');
function state(n: number) {
  city.main.setPrice('americano',n);
  return JSON.stringify(city.serialize());
}
const old = state(170), next = state(200);
const stamp = SAVE_NS + ':savedAt', day = SAVE_NS + ':savedDay', head = key + ':committed-v1';
afterEach(() => vi.unstubAllGlobals());

function profile() {
  const values = new Map([[key,old],[stamp,'123'],[day,'1']]);
  const store = {
    keys: () => [...values.keys()],
    getItem: (k:string) => values.get(k) ?? null,
    setItem: (k:string,v:string) => { values.set(k,v); },
    removeItem: (k:string) => { values.delete(k); },
  };
  vi.stubGlobal('localStorage',store);
  let tail = Promise.resolve(true);
  const lock = (_:string, work:()=>Promise<boolean>) => tail = tail.then(work,work);
  const warn = vi.fn();
  const open = async () => {
    const slot = new ClientSlot(key,store,warn,lock);
    expect(await slot.run(() => { slot.commit(slot.baseline!); return true; })).toBe(true);
    return slot;
  };
  return {open,values,store,warn};
}

for (const n of [2,3,4,5]) it('one writer from '+n+' concurrent tabs including an ABA transition',async () => {
  const p = profile();
  const tabs = await Promise.all(Array.from({length:n},p.open));
  const sent = vi.fn();
  const results = await Promise.all(tabs.map(slot => slot.run(async () => {
    slot.commit(next,123);
    await Promise.resolve();
    slot.commit(old,123);
    sent();
    return true;
  })));
  expect(results.filter(Boolean)).toHaveLength(1);
  expect(sent).toHaveBeenCalledOnce();
  expect(p.warn).toHaveBeenCalledTimes(n-1);
  expect(p.values.get(key)).toBe(old);
});

for (const target of [key,stamp,day,head]) it('rolls back refusal of '+target,async () => {
  const p = profile(), slot = await p.open();
  const before = new Map(p.values), put = p.store.setItem;
  p.store.setItem = (k,v) => {
    if (k === target) throw new DOMException('Full','QuotaExceededError');
    put(k,v);
  };
  expect(await slot.run(() => {slot.commit(next);return true;})).toBe(false);
  expect(p.values).toEqual(before);
  expect(p.warn).toHaveBeenCalledOnce();
});

it('repairs a failed rollback on next launch and retains the displaced bytes',async () => {
  const p = profile(), slot = await p.open(), put = p.store.setItem;
  p.store.setItem = (k,v) => {
    if (k===stamp || (k===key && v===old)) throw Error('full');
    put(k,v);
  };
  expect(await slot.run(() => {slot.commit(next);return true;})).toBe(false);
  p.store.setItem = put;
  expect((await p.open()).baseline).toBe(old);
  expect(p.values.get(stamp)).toBe('123');
  expect([...p.values.values()]).toContain(next);
});

it('rejects a stale session and keeps the committed version after a legacy overwrite',async () => {
  const p = profile(), a = await p.open();
  await a.run(() => {a.commit(next,456);return true;});
  p.values.set(key,old);
  p.values.set(stamp,'999');
  expect(await a.run(() => true)).toBe(false);
  expect((await p.open()).baseline).toBe(next);
  expect(p.values.get(stamp)).toBe('456');
  expect([...p.values.entries()].some(([k,v])=>k.includes(':displaced:')&&v===old)).toBe(true);
});

it('refuses reset from an old tab after another tab imports',async () => {
  const p = profile(), a = await p.open(), b = await p.open();
  await b.run(() => {b.commit(next); b.stop(); return true;});
  expect(await a.run(() => {a.commit(null);return true;})).toBe(false);
  expect(await b.run(() => true)).toBe(false);
  expect(p.values.get(key)).toBe(next);
});

it('does not initialise a cloud writer on denied locks or malformed local data',async () => {
  const p = profile(), start = vi.fn(() => true);
  const locked = new ClientSlot(key,p.store,p.warn,async () => {throw Error('denied');});
  expect(await locked.run(start)).toBe(false);
  p.values.set(key,'bad');
  const broken = new ClientSlot(key,p.store,p.warn,async (_,work)=>work());
  expect(await broken.run(start)).toBe(false);
  expect(start).not.toHaveBeenCalled();
  expect(p.values.get(key)).toBe('bad');
});

it('a login change fences the previous tab before local mutation',async () => {
  const p = profile(), slot = await p.open();
  slot.bindAccount(()=>false);
  expect(await slot.run(()=>{slot.commit(next);return true;})).toBe(false);
  expect(p.values.get(key)).toBe(old);
});

const cloud = (raw:string) => ({save:compressToBase64(raw),savedAt:123,day:1});
for (const error of ['diverged','read','drop','delete','reject']) it('Web protects both copies on '+error,async () => {
  const p = profile(), slot = await p.open();
  let remote = cloud(old);
  const api = {
    read: vi.fn(async () => remote),
    write: vi.fn(async () => {if (error==='reject') throw Error('HTTP 409');}),
  };
  const replica = new WebReplica(slot,api);
  await slot.run(async () => {await replica.start();return true;});
  if (error==='diverged'||error==='delete') remote = cloud(state(190));
  if (error==='read') api.read.mockRejectedValueOnce(Error('offline'));
  const raw = error==='delete'?null:next;
  expect(await slot.run(()=>{slot.commit(raw);return replica.sync(raw,true);})).toBe(false);
  expect(api.write).toHaveBeenCalledTimes(['drop','reject'].includes(error)?1:0);
  expect(p.values.get(key)??null).toBe(raw);
  expect(await slot.run(()=>replica.sync(raw,true))).toBe(false);
  expect(api.write).toHaveBeenCalledTimes(['drop','reject'].includes(error)?1:0);
});

it('VK detects a lost backup chunk before live keys may be touched',async () => {
  const backup = vkBackup('gdqa_previous_', 'abcdefghijkl',123,1,4);
  const data:Record<string,string> = {};
  await expect(backup.stage(async (k,v)=>{if(!k.endsWith('1'))data[k]=v;},async ()=>data)).rejects.toThrow();
  expect(Object.keys(data).every(k=>k.startsWith('gdqa_previous_'))).toBe(true);
});

it('recovers a close proposal only against its exact base',async () => {
  const p = profile(), a = await p.open();
  a.stageClose(next);
  const b = await p.open();
  expect(b.baseline).toBe(next);
  expect(await a.run(()=>true)).toBe(false);
  b.stageClose(old);
  const latest = state(210);
  await b.run(()=>{b.commit(latest);return true;});
  expect((await p.open()).baseline).toBe(latest);
});

it('does not silently choose conflicting close proposals',async () => {
  const p = profile(), a = await p.open(), b = await p.open();
  a.stageClose(next);
  b.stageClose(state(190));
  expect((await p.open()).baseline).toBe(old);
});
