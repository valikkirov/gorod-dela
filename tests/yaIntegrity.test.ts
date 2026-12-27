import { expect, it } from 'vitest';
import { compressToBase64 } from 'lz-string';
import { YandexSaveSync, type YaSnapshot } from '../src/game/yandexSave';
import { validHead } from '../src/game/yaLedger';

const key = 'fixture';
const city = (price: number) => JSON.stringify({ main: {day:1, time:360, seed:1, cash:200000, sales:0, price} });
const pack = (price: number, savedAt = 123) => ({save:compressToBase64(city(price)),savedAt});
const validate = (raw: string) => Number.isInteger(JSON.parse(raw).main.price);

function device(remote: () => YaSnapshot, send: (data: YaSnapshot) => Promise<void>) {
  const map = new Map([[key,city(170)]]);
  const storage = {
    getItem: (k:string) => map.get(k) ?? null,
    setItem: (k:string,v:string) => { map.set(k,v); },
    removeItem: (k:string) => { map.delete(k); },
  };
  const open = () => new YandexSaveSync({
    getData:async () => ({...remote()}),
    setData:async (data,flush) => { expect(flush).toBe(true); await send(data as unknown as YaSnapshot); },
  },storage,key,validate);
  const sync = open();
  return {sync,open,map,save(price:number) {
    map.set(key,city(price));
    return sync.record(city(price),true);
  }};
}

for (const count of [2,3]) it('007 detects sibling writes from '+count+' devices and preserves each local city',async () => {
  let cloud: YaSnapshot = pack(170);
  const writes: YaSnapshot[] = [];
  let release!: () => void;
  const all = new Promise<void>(resolve => { release = resolve; });
  const devices = Array.from({length:count},() => device(() => cloud,async next => {
    writes.push(next);
    if (writes.length === count) release();
    await all;
    cloud = next;
  }));
  await Promise.all(devices.map(d => d.sync.start()));
  const results = await Promise.all(devices.map((d,i) => d.save(180+i*10)));
  expect(results.filter(Boolean)).toHaveLength(1);
  for (const [i,d] of devices.entries()) {
    expect(d.sync.status).toBe(results[i] ? 'saved' : 'conflict');
    const restart = d.open();
    expect(await restart.start()).toBe(city(180+i*10));
    if (!results[i]) expect(restart.status).toBe('conflict');
  }
  expect(writes).toHaveLength(count);
});

it('007 write acknowledged but replaced between the two reads',async () => {
  let cloud: YaSnapshot = pack(170);
  const d = device(() => cloud,async data => {
    cloud = data;
    setTimeout(() => { cloud = pack(190,data.savedAt+1); },50);
  });
  await d.sync.start();
  expect(await d.save(200)).toBe(false);
  expect(d.sync.status).toBe('conflict');
  expect(d.map.get(key)).toBe(city(200));
});

it('007 later cloud timestamp cannot silently evict an existing confirmed sibling',async () => {
  let cloud = pack(170);
  const d = device(() => cloud,async () => {throw Error('unexpected write');});
  await d.sync.start();
  cloud = pack(220,456);
  const restart = d.open();
  expect(await restart.start()).toBe(city(170));
  expect(restart.status).toBe('conflict');
  expect(await restart.installCloud(cloud,city(170))).toBe(true);
  expect(d.map.get(key+':ya-before-load')).toBe(city(170));
  expect(d.map.get(key)).toBe(city(220));
});

it('007 acknowledgement without remote deletion cannot complete reset',async () => {
  const d = device(() => pack(170),async () => {});
  await d.sync.start();
  expect(await d.sync.reset()).toBe(false);
  expect(d.map.get(key+':ya-before-reset')).toBe(city(170));
  expect(d.map.get(key)).toBe(city(170));
  expect(d.sync.status).toBe('conflict');
});

it('007 incomplete transaction records are not a migration source',() => {
  expect(validHead({raw:null,revision:null,date:null})).toBe(true);
  expect(validHead({raw:city(170)} as never)).toBeFalsy();
  expect(validHead({raw:null,revision:null,date:null,reset:{}} as never)).toBeFalsy();
});
