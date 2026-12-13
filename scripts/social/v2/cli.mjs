import fs from 'node:fs';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import { check, Invalid, parse, utc } from './common.mjs';
import { loadConfig, loadQueue } from './queue.mjs';
import { emptyState, Store } from './state-store.mjs';
import { approve, cancel, pause, reconcile } from './operations.mjs';
import { dispatch } from './dispatcher.mjs';
import { summary } from './report.mjs';
import { applySnapshot, snapshot } from './migrate.mjs';
import { adapters } from './adapters/index.mjs';
import { mockIO } from './adapters/mock.mjs';

const common = 'config queue at store format';
const commands = {
  init: 'store', export: 'store out', restore: 'store from',
  validate: common, plan: common + ' dry-run', status: common,
  migrate: 'store from at mapping commit dry-run apply confirm out',
  approve: common + ' id by digest', cancel: common + ' id',
  pause: 'store target at', resume: 'store target at',
  reconcile: common + ' id by action note remote attempt',
  'confirm-manual': common + ' id by note remote',
  run: common + ' test adapter out alerts',
  'health-read-only': common + ' test adapter',
};

function optionsFor(cmd, args) {
  check(Object.hasOwn(commands, cmd), 'unknown command');
  const options = Object.fromEntries(commands[cmd].split(' ').map(k => [k, {
    type: ['test', 'dry-run', 'apply'].includes(k) ? 'boolean' : 'string',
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

export async function cli([cmd = 'plan', ...args]) {
  const v = optionsFor(cmd, args);
  const at = v.at ? utc(v.at) : undefined;
  const clock = () => at ?? Date.now();
  const readOnly = ['validate', 'plan', 'status', 'health-read-only'].includes(cmd);
  if (cmd === 'migrate') {
    check(v.from && Boolean(v.apply) !== Boolean(v['dry-run']), 'select dry-run or explicit import');
    const data = snapshot(v.from, clock(), {
      commit: v.commit ?? sourceCommit(v.from), mapping: v.mapping ? parse(fs.readFileSync(v.mapping, 'utf8')) : {},
    });
    if (v['dry-run']) return data.report;
    check(v.store && v.out && v.confirm, 'migration confirmation, store and output required');
    const store = new Store(v.store);
    try {
      return { result: applySnapshot(store, data, v.out, v.confirm, clock()), ...data.report };
    } finally {
      store.close();
    }
  }
  check(v.store || readOnly, 'explicit private store required');
  if (cmd === 'init' || cmd === 'restore') {
    check(cmd === 'init' || v.from, 'backup required');
    Store.create(v.store, v.from).close();
    return { result: cmd, mode: 'test' };
  }
  const store = v.store ? new Store(v.store, readOnly) : null;
  try {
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
    if (cmd === 'plan' || cmd === 'status') return summary(store?.read() ?? emptyState(), jobs, clock());
    if (cmd === 'run' || cmd === 'health-read-only') {
      check(v.test && v.adapter === 'mock', 'only --test --adapter mock is available');
      const cfg = config();
      const io = mockIO(cfg, v.out);
      if (cmd === 'health-read-only') {
        const checks = {};
        for (const [targetId, dest] of Object.entries(cfg.targets)) {
          const job = { targetId, dest, retry: cfg.retry };
          checks[targetId] = await adapters[dest.adapter].healthReadOnly({
            job, io, before: write => check(!write, 'write forbidden in health check'),
          });
        }
        return { mock: true, checks };
      }
      check(!jobs.some(j => j.adapter === 'manual') || (v.out && fs.lstatSync(v.out).isDirectory()),
        'private package directory required');
      check(!cfg.notifications || v.alerts, 'private alert file required');
      const sink = cfg.notifications ? alert => fs.appendFileSync(v.alerts, JSON.stringify(alert) + '\n', { mode: 0o600 }) : null;
      return { mock: true, ...await dispatch({ store, load, io, clock, sink }) };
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
    if (process.argv[2] === 'run' && (report.counts.partial || report.counts.needs_review ||
        report.counts.blocked || report.rows.some(r => r.status === 'retry_wait') ||
        Object.values(report.content).includes('partial'))) process.exitCode = 3;
  } catch (error) {
    console.error(JSON.stringify({ error: error instanceof Invalid ? error.message : 'check arguments, files or store integrity' }));
    process.exitCode = 2;
  }
}
