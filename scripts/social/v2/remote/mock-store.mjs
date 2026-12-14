import { check } from '../common.mjs';

// The simulator owns the fault injector. A writer only gets read and conditional
// writes. The interval between checking the precondition and committing has no await.
function reject(status) {
  throw Object.assign(new Error('mock object storage request refused'), { status });
}

export class MockObjectStore {
  #objects = new Map();
  #version = 0;
  #hook;
  #meter = { gets: 0, puts: 0, readBytes: 0, sentBytes: 0, writtenBytes: 0, storedBytes: 0 };

  constructor({ hook } = {}) {
    this.#hook = hook;
  }

  stats() {
    return { ...this.#meter, keys: this.#objects.size, versions: this.#version };
  }

  async get(key) {
    this.#meter.gets++;
    await this.#hook?.({ op: 'get', phase: 'before', key });
    const object = this.#objects.get(key);
    if (!object) reject(404);
    const response = { data: Buffer.from(object.data), etag: object.etag };
    this.#meter.readBytes += response.data.length;
    await this.#hook?.({ op: 'get', phase: 'after', key, ...response });
    return response;
  }

  async putIfAbsent(key, data) {
    return this.#write('putIfAbsent', key, data);
  }

  async putIfMatch(key, data, expected) {
    check(typeof expected === 'string' && expected.length && expected !== '*' &&
      /^[a-z0-9][a-z0-9_-]*\/control\/head$/.test(key), 'conditional writes restricted to head');
    return this.#write('putIfMatch', key, data, expected);
  }

  async #write(op, key, value, expected) {
    check(typeof key === 'string' && key.length && Buffer.isBuffer(value), 'object key and bytes required');
    const data = Buffer.from(value);
    this.#meter.puts++;
    this.#meter.sentBytes += data.length;
    await this.#hook?.({ op, phase: 'before', key, expected, data: Buffer.from(data) });
    const previous = this.#objects.get(key);
    if (expected !== previous?.etag) reject(412);
    const etag = 'opaque-' + ++this.#version;
    this.#objects.set(key, { etag, data });
    this.#meter.writtenBytes += data.length;
    this.#meter.storedBytes += data.length - (previous?.data.length ?? 0);
    await this.#hook?.({ op, phase: 'after', key, expected, etag, data: Buffer.from(data) });
    return { etag };
  }
}

// Explicit illustrative unit prices in RUB. Project each measured class of run
// separately. Count all written versions for a month, even superseded pointers.
export function estimate(samples, { getPerThousand = 0.5, putPerThousand = 1,
  storagePerGiB = 5, readPerGiB = 2, other = 0 } = {}) {
  const values = [getPerThousand, putPerThousand, storagePerGiB, readPerGiB, other];
  check(values.every(v => Number.isFinite(v) && v >= 0), 'invalid price');
  const usage = { gets: 0, puts: 0, readBytes: 0, sentBytes: 0, writtenBytes: 0 };
  for (const { count, stats } of samples) {
    check(Number.isSafeInteger(count) && count >= 0, 'invalid frequency');
    for (const k of Object.keys(usage)) {
      check(Number.isSafeInteger(stats[k]) && stats[k] >= 0, 'invalid counters');
      usage[k] += count * stats[k];
      check(Number.isSafeInteger(usage[k]), 'counter overflow');
    }
  }
  const incurred = other + (usage.gets * getPerThousand + usage.puts * putPerThousand) / 1000 +
    (usage.writtenBytes * storagePerGiB + usage.readBytes * readPerGiB) / 2 ** 30;
  check(Number.isFinite(incurred), 'estimate overflow');
  const rubles = Math.ceil(incurred * 100) / 100;
  return { usage, rubles, warning: rubles >= 100, budgetReached: rubles >= 200 };
}
