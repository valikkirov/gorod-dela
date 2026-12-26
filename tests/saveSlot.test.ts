import { describe, expect, it, vi } from 'vitest';
import { SaveSlot } from '../src/game/saveSlot';

const key = 'slot', date = key + ':ya-local-date';
function profile() {
  const values = new Map([[key, '170'], [date, '123']]);
  const store = {
    getItem: (k: string) => values.get(k) ?? null,
    setItem: (k: string, v: string) => { values.set(k, v); },
    removeItem: (k: string) => { values.delete(k); },
  };
  let tail = Promise.resolve(false);
  const lock = (_: string, task: () => Promise<boolean>) => tail = tail.then(task, task);
  async function tab() {
    const warn = vi.fn();
    const slot = new SaveSlot(key, store, warn, lock);
    expect(await slot.open(async () => true)).toBe(true);
    const save = (v: string) => slot.run(() => { slot.setItem(key, v); return true; });
    return { slot, warn, save };
  }
  return { values, store, tab };
}

describe('FIX-006 local writer', () => {
  it('serializes competing writes from three documents and never adopts another baseline', async () => {
    const r = profile();
    const [a,b,c] = await Promise.all([r.tab(),r.tab(),r.tab()]);
    expect(await Promise.all([b.save('200'),a.save('170'),c.save('210')])).toEqual([true,false,false]);
    expect(r.values.get(key)).toBe('200');
    expect(await a.save('220')).toBe(false);
    expect(a.warn).toHaveBeenCalledOnce();
    expect(await b.save('230')).toBe(true);
    expect(await (await r.tab()).save('240')).toBe(true);
  });

  it('rejects ABA even if the data and timestamp return to the initial values', async () => {
    const r = profile(), a = await r.tab(), b = await r.tab();
    await b.save('200');
    await b.save('170');
    r.values.set(date,'123');
    expect(await a.save('220')).toBe(false);
    expect(r.values.get(key)).toBe('170');
  });

  it('detects an external change even without a revision or a storage event', async () => {
    const r = profile(), a = await r.tab();
    r.values.set(key,'200');
    expect(await a.save('170')).toBe(false);
    expect(r.values.get(key)).toBe('200');
  });

  it('checks the revision before even starting a destructive operation', async () => {
    const r = profile(), a = await r.tab(), b = await r.tab();
    await b.save('200');
    const body = vi.fn(() => { a.slot.removeItem(key); return true; });
    expect(await a.slot.run(body)).toBe(false);
    expect(body).not.toHaveBeenCalled();
    expect(r.values.get(key)).toBe('200');
  });

  it('cannot resurrect a save after a queued reset', async () => {
    const r = profile(), a = await r.tab(), b = await r.tab();
    const reset = b.slot.run(() => { b.slot.removeItem(key); b.slot.stop(); return true; });
    expect(await Promise.all([reset,b.save('220'),a.save('170')])).toEqual([true,false,false]);
    expect(r.values.has(key)).toBe(false);
    expect(r.values.has(date)).toBe(false);
  });

  for (const target of [key,date,key+':ya-revision']) for (const fault of ['quota','drop']) {
    it(target + ' ' + fault + ' keeps both the old save and date', async () => {
      const r = profile(), a = await r.tab();
      const original = r.store.setItem;
      r.store.setItem = (k,v) => {
        if (k !== target) return original(k,v);
        if (fault === 'quota') throw new Error('quota');
      };
      expect(await a.save('200')).toBe(false);
      expect(r.values.get(key)).toBe('170');
      expect(r.values.get(date)).toBe('123');
      expect(a.warn).toHaveBeenCalledOnce();
    });
  }

  it('dates only verified writes, ignoring identical bytes', async () => {
    const r = profile(), a = await r.tab();
    const get = vi.spyOn(r.store,'getItem'), set = vi.spyOn(r.store,'setItem');
    await a.save('170');
    expect(set).not.toHaveBeenCalled();
    await a.save('200');
    const written = set.mock.invocationCallOrder[set.mock.calls.findIndex(([k])=>k===key)];
    const dated = set.mock.invocationCallOrder[set.mock.calls.findIndex(([k])=>k===date)];
    expect(get.mock.calls.some(([k],i)=> k===key && get.mock.invocationCallOrder[i]>written && get.mock.invocationCallOrder[i]<dated)).toBe(true);
    expect(Number(r.values.get(date))).toBeGreaterThan(123);
  });

  it('rejects a denied lock before SDK or local startup', async () => {
    const r = profile(), warn = vi.fn(), start = vi.fn(async () => true);
    const slot = new SaveSlot(key,r.store,warn,async () => { throw Error('denied'); });
    expect(await slot.open(start)).toBe(false);
    expect(start).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledOnce();
  });
});
