import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { cli } from './cli.mjs';
import { backup } from './backup.mjs';
import { check, fields, Invalid, parse, positive } from './common.mjs';
import { privatePath, privateText } from './private-files.mjs';
import { Store } from './state-store.mjs';
import { beat } from './watch.mjs';

export function settings(file, confirmTest) {
  const cfg = parse(privateText(file));
  const remote = cfg.adapter === 'staging';
  fields(cfg, ['version', 'adapter', 'store', 'config', 'queue', 'intervalSeconds', 'backup', 'heartbeatDir'],
    remote ? ['permit', 'credentials'] : ['out', 'alerts']);
  fields(cfg.backup, ['dir', 'keyFile', 'everySeconds', 'keepDays']);
  check(cfg.version === 1 && (remote ? confirmTest && cfg.permit && cfg.credentials :
    cfg.adapter === 'mock' && !confirmTest), 'explicit test worker settings required');
  check(positive(cfg.intervalSeconds) && cfg.intervalSeconds >= 10 && cfg.intervalSeconds <= 86400 &&
    positive(cfg.backup.everySeconds) && cfg.backup.everySeconds >= cfg.intervalSeconds &&
    cfg.backup.everySeconds <= 86400 && positive(cfg.backup.keepDays) && cfg.backup.keepDays >= 30 &&
    cfg.backup.keepDays <= 3650, 'check worker interval and retention');
  for (const value of [cfg.store, cfg.config, cfg.queue, cfg.backup.dir, cfg.backup.keyFile, cfg.heartbeatDir,
    ...['out', 'alerts', 'permit', 'credentials'].filter(k => k in cfg).map(k => cfg[k])]) {
    check(typeof value === 'string' && path.isAbsolute(value), 'worker requires absolute paths');
  }
  privatePath(cfg.store);
  privatePath(path.dirname(cfg.store), true);
  privatePath(cfg.backup.dir, true);
  privatePath(cfg.heartbeatDir, true);
  return cfg;
}

// A separate SQLite writer lock is released by the OS even on process death.
// Never lock the queue database while awaiting network I/O or sleeping.
function lockWorker(file) {
  const lock = file + '.worker-lock';
  fs.closeSync(fs.openSync(lock, fs.constants.O_CREAT | fs.constants.O_RDWR | fs.constants.O_NOFOLLOW, 0o600));
  const db = new DatabaseSync(privatePath(lock));
  try {
    db.exec('BEGIN IMMEDIATE');
    return db;
  } catch {
    db.close();
    throw new Invalid('worker already running or lock unavailable');
  }
}

async function cycle(cfg, signal) {
  const args = ['run', '--test', '--adapter', cfg.adapter];
  if (cfg.adapter === 'staging') args.push('--confirm-test');
  for (const k of ['store', 'config', 'queue', 'permit', 'credentials', 'out', 'alerts']) {
    if (cfg[k]) args.push('--' + k, cfg[k]);
  }
  let store, status = 'database_error';
  const save = async intervalMs => {
    status = 'backup_failed';
    await backup(cfg, { intervalMs });
    status = 'worker_error';
  };
  try {
    store = new Store(cfg.store, true);
    if (store.read().lastClock > Date.now()) {
      status = 'clock_error';
      throw new Invalid('clock went backwards');
    }
    check((store.read().profile ?? 'mock') === cfg.adapter, 'wrong worker store');
    await save(cfg.backup.everySeconds * 1000);
    const before = store.lastEvent();
    let report;
    try {
      report = await cli(args, { signal });
    } finally {
      if (store.lastEvent() !== before) await save(0);
    }
    const { at, counts, paused, alert, permitExpires } = report;
    beat(cfg.heartbeatDir, ['unavailable', 'needs_review'].includes(alert) ? 'worker_error' : 'ok',
      Date.now(), permitExpires);
    return { at, counts, paused, alert, adapter: cfg.adapter };
  } catch (error) {
    beat(cfg.heartbeatDir, status, Date.now());
    throw error;
  } finally {
    store?.close();
  }
}

export async function worker(cfg, { once, signal, tick = cycle, wait = sleep,
  log = report => console.log(JSON.stringify(report)) }) {
  const lock = lockWorker(cfg.store);
  try {
    while (!signal.aborted) {
      log(await tick(cfg, signal));
      if (once || signal.aborted) break;
      try {
        await wait(cfg.intervalSeconds * 1000, undefined, { signal });
      } catch (error) {
        if (!signal.aborted) throw error;
      }
    }
  } finally {
    lock.close();
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  process.umask(0o077);
  const stop = new AbortController();
  for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => stop.abort());
  try {
    const { values: v } = parseArgs({ options: {
      settings: { type: 'string' }, once: { type: 'boolean' }, loop: { type: 'boolean' },
      'confirm-test': { type: 'boolean' },
    } });
    check(Boolean(v.once) !== Boolean(v.loop), 'choose --once or --loop');
    await worker(settings(v.settings, v['confirm-test']), { once: v.once, signal: stop.signal });
  } catch (error) {
    console.error(JSON.stringify({ error: error instanceof Invalid ? error.message : 'check worker settings, backup or store' }));
    process.exitCode = 2;
  }
}
