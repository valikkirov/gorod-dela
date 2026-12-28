import { YaLedger } from './yaLedger';

type Method = 'get' | 'set';
type WindowLog = Record<Method,number[]>;

// Account for attempts (including SDK failures) before sending. Eight slots are
// reserved for confirmation, opening and reset. Never treat an I/O error as 0.
export function reserve(log: WindowLog, method: Method, now: number, priority: boolean) {
  if (!Number.isSafeInteger(now)) throw Error('Clock unavailable');
  const times = log[method];
  if (!Array.isArray(times) || !times.every(Number.isSafeInteger)) throw Error('Invalid quota ledger');
  const recent = times.filter(t => now - t <= 300_000);
  if (recent.length >= (priority ? 100 : 92)) throw Error('Yandex SDK quota');
  return {...log,[method]:[...recent,now]};
}

let db: Promise<YaLedger> | undefined;
const memory = new WeakMap<object,WindowLog>();
export function countRequest(player: object, method: Method, now: number, priority: boolean) {
  const empty = {get:[],set:[]};
  if (typeof window === 'undefined') {
    memory.set(player,reserve(memory.get(player) ?? empty,method,now,priority));
    return;
  }
  // A single origin-wide budget also covers reload, simultaneous tabs and
  // account transitions. Different devices have no shared client-side clock.
  db ??= YaLedger.open('sdk','gorod-dela-ya-budget');
  return db.then(store => store.transact(head => {
    const log = reserve(head ? JSON.parse(head.raw!) : empty,method,now,priority);
    return {raw:JSON.stringify(log),date:null,revision:null};
  }));
}

export function checkPayload(existing: Record<string,unknown>, data: Record<string,unknown>) {
  const size = new TextEncoder().encode(JSON.stringify({...existing,...data})).length;
  if (size > 200_000) throw Error('Yandex player data too large');
}
