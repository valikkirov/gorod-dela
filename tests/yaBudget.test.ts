import { expect, it } from 'vitest';
import { checkPayload, reserve } from '../src/game/yaBudget';

it('008 reserves 8 calls and enforces independent rolling windows across reloads',()=>{
  let log: Parameters<typeof reserve>[0] = {get:[],set:[]};
  for (const method of ['get','set'] as const) {
    for (let i=0;i<92;i++) log = reserve(log,method,1000,false);
    expect(()=>reserve(log,method,1001,false)).toThrow();
    log = JSON.parse(JSON.stringify(log));
    for (let i=0;i<8;i++) log = reserve(log,method,1001,true);
    expect(()=>reserve(log,method,301000,true)).toThrow();
    expect(()=>reserve(log,method,999,true)).toThrow();
    expect(reserve(log,method,301001,false)[method]).toHaveLength(9);
  }
});

it('008 counts UTF-8 bytes, unrelated keys and metadata before setData',()=>{
  const next={save:'abc',savedAt:987};
  const room=200000-JSON.stringify({...next,other:''}).length;
  expect(()=>checkPayload({other:'a'.repeat(room)},next)).not.toThrow();
  expect(()=>checkPayload({other:'a'.repeat(room+1)},next)).toThrow();
  expect(()=>checkPayload({other:'Я'.repeat(100000)},next)).toThrow();
});
