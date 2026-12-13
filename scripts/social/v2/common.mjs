import { createHash } from 'node:crypto';

// Only diagnostics from this vocabulary cross the CLI boundary. Never serialize an upstream exception.
export class Invalid extends Error {}
export function check(ok, reason) {
  if (!ok) throw new Invalid(reason);
}

export function fields(obj, required, optional = []) {
  check(obj && Object.getPrototypeOf(obj) === Object.prototype &&
    required.every(k => Object.hasOwn(obj, k)) &&
    Object.keys(obj).every(k => required.includes(k) || optional.includes(k)), 'invalid or unknown field');
}

export function alias(value) {
  check(typeof value === 'string' && /^[a-z0-9][a-z0-9_-]{0,99}$/.test(value) &&
    !Object.hasOwn(Object.prototype, value), 'invalid alias');
  return value;
}

export function positive(n) {
  return Number.isSafeInteger(n) && n > 0;
}

export function unique(list) {
  check(Array.isArray(list) && new Set(list).size === list.length, 'duplicate or invalid list');
  return list;
}

export function sha(value) {
  return createHash('sha256').update(value).digest('hex');
}

export function digest(value) {
  return sha(JSON.stringify(value, (_, v) => v && Object.getPrototypeOf(v) === Object.prototype
    ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a < b ? -1 : 1)) : v));
}

export function parse(data) {
  try {
    return JSON.parse(data);
  } catch {
    throw new Invalid('invalid JSON');
  }
}

export function iso(ms) {
  check(Number.isSafeInteger(ms) && ms >= 0 && ms < 253402300800000, 'invalid clock');
  return new Date(ms).toISOString();
}

export function utc(value) {
  check(typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(value)
    && iso(Date.parse(value)) === (value.includes('.') ? value : value.slice(0, -1) + '.000Z'),
    'expected a valid UTC timestamp');
  return Date.parse(value);
}

const zones = new Map();
export function local(ms, zone) {
  if (!zones.has(zone)) {
    check(typeof zone === 'string' && /^(UTC|[A-Za-z_]+\/[A-Za-z_0-9+/-]+)$/.test(zone), 'invalid IANA timezone');
    try {
      zones.set(zone, new Intl.DateTimeFormat('sv-SE', {
        timeZone: zone, dateStyle: 'short', timeStyle: 'medium', hourCycle: 'h23',
      }));
    } catch {
      throw new Invalid('invalid IANA timezone');
    }
  }
  return zones.get(zone).format(ms).replace(' ', 'T');
}

// Wall clock input is allowed only when it identifies exactly one UTC instant.
export function fromLocal(value, zone) {
  const base = utc(value + 'Z');
  const offsets = new Set([-1, 0, 1].map(day => {
    const sample = base + day * 86400000;
    return utc(local(sample, zone) + 'Z') - sample;
  }));
  const results = [...offsets].map(offset => base - offset).filter(ms => local(ms, zone) === value);
  check(results.length === 1, 'missing or ambiguous local time');
  return results[0];
}
