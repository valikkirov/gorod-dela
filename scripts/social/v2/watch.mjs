import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { alertTelegram } from './alerts.mjs';
import { stagingIO } from './adapters/staging.mjs';
import { check, digest, iso, parse, positive, utc } from './common.mjs';
import { privatePath, privateText } from './private-files.mjs';
import { Store } from './state-store.mjs';

const failures = ['backup_failed', 'worker_error', 'database_error', 'clock_error'];
const heartbeat = directory => path.join(privatePath(directory, true), 'heartbeat.json');

export function beat(directory, status, now, permitExpires) {
  check(status === 'ok' || failures.includes(status), 'invalid worker status');
  const file = heartbeat(directory);
  const temp = file + '.' + randomUUID();
  fs.writeFileSync(temp, JSON.stringify({ at: iso(now), status, permitExpires }),
    { flag: 'wx', mode: 0o600, flush: true });
  fs.renameSync(temp, file);
}

// Independent of the dispatch loop, including when its volume is unavailable.
export function inspect({ directory, database, maxAge }, now) {
  check(positive(maxAge) && maxAge <= 86400, 'invalid heartbeat threshold');
  const issues = new Set();
  try {
    const { at, status, permitExpires } = parse(privateText(heartbeat(directory)));
    const age = now - utc(at);
    if (age < 0) issues.add('clock_error');
    if (age > maxAge * 1000) issues.add('heartbeat_missing');
    if (status !== 'ok') issues.add(failures.includes(status) ? status : 'worker_error');
    if (positive(permitExpires) && permitExpires <= now + 3600000) issues.add('access_expiring');
  } catch {
    issues.add('heartbeat_missing');
  }
  try {
    const db = new Store(privatePath(database), true);
    try {
      if (db.read().lastClock > now) issues.add('clock_error');
    } finally { db.close(); }
  } catch {
    issues.add('database_error');
  }
  return [...issues];
}

export async function watch(options, now = Date.now()) {
  const { database, state, permit, credentials, confirmTest } = options;
  check(path.resolve(database) !== path.resolve(state), 'choose a separate monitoring store');
  const health = inspect(options, now);
  const store = new Store(privatePath(state));
  try {
    if (confirmTest) {
      const io = stagingIO({
        config: { targets: {}, notifications: true, retry: { attempts: 1, baseMs: 1000, maxMs: 1000, timeoutMs: 15000 } },
        jobs: [], state: store.read(), permitFile: permit, credentials,
      });
      const alert = await alertTelegram(store, io, { rows: [{ status: 'monitor' }], health });
      return { alert, health };
    }
    check(!permit && !credentials && store.read().profile === 'mock', 'local monitor requires mock store');
    const signature = digest(health);
    if (signature === store.read().notices.monitor) return { alert: 'unchanged' };
    store.transaction(s => { s.notices.monitor = signature; });
    return { alert: 'local', health };
  } finally { store.close(); }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  process.umask(0o077);
  try {
    const { values: v } = parseArgs({ options: {
      directory: { type: 'string' }, database: { type: 'string' }, state: { type: 'string' },
      'max-age-seconds': { type: 'string' }, 'confirm-test': { type: 'boolean' },
      permit: { type: 'string' }, credentials: { type: 'string' },
    } });
    const result = await watch({ ...v, maxAge: Number(v['max-age-seconds']), confirmTest: v['confirm-test'] });
    if (result.alert !== 'unchanged') console.log(JSON.stringify(result));
    if (['unavailable', 'needs_review'].includes(result.alert)) process.exitCode = 3;
  } catch {
    console.error('check monitoring settings or state');
    process.exitCode = 2;
  }
}
