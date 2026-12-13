import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import { check, Invalid, parse, utc } from './common.mjs';
import { loadConfig, loadQueue } from './queue.mjs';
import { emptyState, Store } from './state-store.mjs';
import { approve, cancel, pause, reconcile, reviewRestore } from './operations.mjs';
import { dispatch } from './dispatcher.mjs';
import { summary } from './report.mjs';
import { applySnapshot, snapshot } from './migrate.mjs';
import { adapters } from './adapters/index.mjs';
import { mockIO } from './adapters/mock.mjs';
import { stagingIO } from './adapters/staging.mjs';
import { alertStatus, alertTelegram, resolveAlert } from './alerts.mjs';
import { backup, verifyBackup, restoreVault } from './backup.mjs';
import { privatePath } from './private-files.mjs';
import { transition } from './transition.mjs';

const common = 'config queue at store format';
const commands = {
  init: 'store profile', export: 'store out', restore: 'store from',
  backup: 'store config queue dir key-file keep-days', 'verify-backup': 'from key-file',
  'restore-vault': 'from out key-file', 'review-restore': 'store snapshot by note through',
  'resolve-alert': 'store by attempt action',
  validate: common, plan: common + ' dry-run', status: common,
  migrate: 'store from at mapping commit dry-run apply confirm out',
  'transition-check': 'store from mapping commit switch record confirm evidence',
  approve: common + ' id by digest', cancel: common + ' id',
  pause: 'store target at', resume: 'store target at',
  reconcile: common + ' id by action note remote attempt',
  'confirm-manual': common + ' id by note remote',
  run: common + ' test adapter out alerts permit credentials confirm-test',
  'notify-only': 'store config queue test adapter permit credentials confirm-test',
  'health-read-only': common + ' test adapter permit credentials',
};

function optionsFor(cmd, args) {
  check(Object.hasOwn(commands, cmd), 'unknown command');
  const options = Object.fromEntries(commands[cmd].split(' ').map(k => [k, {
    type: ['test', 'dry-run', 'apply', 'confirm-test'].includes(k) ? 'boolean' : 'string',
  }]));
  const { values } = parseArgs({ args, options });
  check(!values.format || values.format === 'json', 'only JSON reports supported');
  return values;
}

function sourceCommit(root) {
  try {
    return execFileSync('git', ['-C', root, 'rev-parse', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return 'fixture';
  }
}

export async function cli([cmd = 'plan', ...args], { signal } = {}) {
  const v = optionsFor(cmd, args);
  const at = v.at === undefined ? undefined : utc(v.at);
  const clock = () => at ?? Date.now();
  const readOnly = ['validate', 'plan', 'status', 'health-read-only', 'backup', 'export'].includes(cmd);
  if (cmd === 'verify-backup') return verifyBackup(v.from, v['key-file']);
  if (cmd === 'restore-vault') return restoreVault(v.from, v['key-file'], v.out);
  if (cmd === 'backup') return backup({ store: v.store, config: v.config, queue: v.queue,
    backup: { dir: v.dir, keyFile: v['key-file'], keepDays: Number(v['keep-days'] ?? 30) } });
  if (cmd === 'migrate' || cmd === 'transition-check') {
    const rehearsal = cmd === 'transition-check';
    check(v.from && (rehearsal || Boolean(v.apply) !== Boolean(v['dry-run'])), 'select dry-run or explicit import');
    const data = snapshot(v.from, clock(), {
      commit: v.commit ?? sourceCommit(v.from), mapping: v.mapping ? parse(fs.readFileSync(v.mapping, 'utf8')) : {},
    });
    if (v['dry-run']) return data.report;
    if (rehearsal) {
      check(['v1', 'v2'].includes(v.switch), 'select rehearsal direction');
      const store = new Store(privatePath(v.store), true);
      try { return transition(store, data, v, clock()); } finally { store.close(); }
    }
    check(v.store && v.out && v.confirm, 'migration confirmation, store and output required');
    const store = new Store(v.store);
    try {
      check(store.read().profile !== 'staging', 'do not import v1 into the test network store');
      return { result: applySnapshot(store, data, v.out, v.confirm, clock()), ...data.report };
    } finally {
      store.close();
    }
  }
  check(v.store || ['validate', 'plan', 'status', 'health-read-only'].includes(cmd), 'explicit private store required');
  if (cmd === 'init' || cmd === 'restore') {
    check(cmd === 'init' || v.from, 'backup required');
    if (v.profile === 'staging') privatePath(path.dirname(v.store), true);
    const created = Store.create(v.store, v.from, v.profile);
    const { id, profile, paused } = created.read();
    created.close();
    return { result: cmd, mode: 'test', storeId: id, profile, paused };
  }
  if (v.adapter === 'staging') {
    check(v.test && v.config && v.queue && v.store && v.permit && v.credentials &&
      !v.at && !v.alerts && !v.out && (cmd === 'health-read-only' || v['confirm-test']),
    'explicit test network options required, simulated time forbidden');
    privatePath(v.store);
    privatePath(path.dirname(v.store), true);
    privatePath(v.config);
    privatePath(v.queue, true);
  } else check(!v.permit && !v.credentials && !v['confirm-test'], 'network options require staging');
  const store = v.store ? new Store(v.store, readOnly) : null;
  try {
    if (cmd === 'review-restore') {
      reviewRestore(store, { ...v, through: utc(v.through) }, clock());
      return { result: cmd, paused: true };
    }
    if (cmd === 'resolve-alert') {
      resolveAlert(store, v, clock());
      return { result: cmd };
    }
    if (cmd === 'export') {
      check(v.out, 'backup path required');
      store.export(v.out);
      return { result: 'exported' };
    }
    if (cmd === 'pause' || cmd === 'resume') {
      pause(store, cmd === 'pause', v.target, clock());
      return { result: cmd, target: v.target ?? 'global' };
    }
    const config = () => loadConfig(v.config ?? 'social/v2/config.example.json');
    const load = () => loadQueue(config(), v.queue ?? 'social/v2/examples');
    const jobs = load();
    if (cmd === 'validate') {
      return { valid: true, deliveries: jobs.map(({ key, revision, digest }) => ({ key, revision, digest })) };
    }
    if (cmd === 'plan' || cmd === 'status') {
      const state = store?.read() ?? emptyState();
      return { ...summary(state, jobs, clock()), alert: alertStatus(state), recovery: state.recoveryHold };
    }
    if (cmd === 'run' || cmd === 'health-read-only' || cmd === 'notify-only') {
      check(v.test && ['mock', 'staging'].includes(v.adapter), 'select explicit test transport');
      const cfg = config();
      const mock = v.adapter === 'mock';
      const io = mock ? mockIO(cfg, v.out) : stagingIO({
        config: cfg, jobs, state: store.read(), permitFile: v.permit, credentials: v.credentials, clock,
      });
      io.signal = signal;
      if (cmd === 'notify-only') {
        check(io.alertJob, 'test alerts required');
        const report = summary(store.read(), jobs, clock());
        return { alert: await alertTelegram(store, io, report, clock) };
      }
      if (cmd === 'health-read-only') {
        const checks = {};
        for (const [targetId, dest] of Object.entries(cfg.targets)) {
          const job = { targetId, dest, retry: cfg.retry };
          checks[targetId] = await adapters[dest.adapter].healthReadOnly({
            job, io, before: write => check(!write, 'write forbidden in health check'),
          });
        }
        if (io.alertJob) checks.alerts = await adapters.telegram.healthReadOnly({
          job: io.alertJob, io, before: write => check(!write, 'write forbidden in health check'),
        });
        return { mock, checks };
      }
      check(!jobs.some(j => j.adapter === 'manual') || (v.out && fs.lstatSync(v.out).isDirectory()),
        'private package directory required');
      check(!mock || !cfg.notifications || v.alerts, 'private alert file required');
      const sink = mock && cfg.notifications ? alert => fs.appendFileSync(v.alerts, JSON.stringify(alert) + '\n', { mode: 0o600 }) : null;
      const report = await dispatch({ store, load, io, clock, sink });
      const alert = await alertTelegram(store, io, report, clock);
      return { mock, ...report, alert, permitExpires: io.expires };
    }
    const job = jobs.find(j => (cmd === 'approve' ? j.contentId : j.key) === v.id);
    check(job, 'specify an existing ID');
    if (cmd === 'approve') {
      check(v.digest === job.digest, 'verify digest with validate');
      approve(store, job, v.by, clock());
    } else if (cmd === 'cancel') {
      cancel(store, job, clock());
    } else {
      reconcile(store, job, {
        action: cmd === 'confirm-manual' ? 'manual' : v.action, actor: v.by,
        note: v.note, remoteId: v.remote, attemptId: v.attempt,
      }, clock());
    }
    return { result: cmd, id: v.id };
  } finally {
    store?.close();
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  process.umask(0o077);
  try {
    const report = await cli(process.argv.slice(2));
    console.log(JSON.stringify(report, null, 2));
    if (['needs_review', 'unavailable'].includes(report.alert) ||
        (process.argv[2] === 'run' && (report.counts.partial || report.counts.needs_review ||
        report.counts.blocked || report.rows.some(r => r.status === 'retry_wait') ||
        Object.values(report.content).includes('partial')))) process.exitCode = 3;
  } catch (error) {
    console.error(JSON.stringify({ error: error instanceof Invalid ? error.message : 'check arguments, files or store integrity' }));
    process.exitCode = 2;
  }
}
