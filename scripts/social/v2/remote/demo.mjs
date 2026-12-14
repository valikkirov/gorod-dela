import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { parseArgs } from 'node:util';
import { check } from '../common.mjs';
import { MockObjectStore, estimate } from './mock-store.mjs';
import { mockPermit, runOnce } from './runner.mjs';

// A whole fixture exercise in one process. The only state shared by calls is
// the simulated durable storage. The next CLI process starts an empty sandbox.
async function demo() {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: {
    'new-mock': { type: 'boolean' }, verify: { type: 'boolean' },
  } });
  check(positionals.length === 1 && positionals[0] === 'init' && values['new-mock'],
    'use init --new-mock only');
  const storage = new MockObjectStore(), mirror = new MockObjectStore();
  const codeSha = execFileSync('git', ['rev-parse', 'HEAD'],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  const now = Date.parse('2026-12-20T09:00:00Z');
  const opts = { environment: 'mock-demo', codeSha, storage, mirror, key: randomBytes(32), clock: () => now };
  const phases = {};
  let revision;
  function counters() {
    const a = storage.stats(), b = mirror.stats();
    return Object.fromEntries(Object.keys(a).map(k => [k, a[k] + b[k]]));
  }
  async function invoke(cmd, name = cmd.op) {
    const before = counters();
    const permit = revision && mockPermit(opts.environment, revision, cmd, now + 120000);
    const result = await runOnce({ ...opts, permit }, cmd);
    revision = result.revision;
    phases[name] = Object.fromEntries(Object.entries(counters()).map(([k, v]) => [k, v - before[k]]));
    return result;
  }
  await invoke({ op: 'init', initialize: true, config: 'social/v2/config.example.json', queue: 'social/v2/examples' });
  if (!values.verify) return { initialized: true, codeSha, mock: true, requests: counters() };

  const { materials } = await invoke({ op: 'plan' });
  await invoke({ op: 'approve', id: 'winter-demo', by: 'editor', digest: materials[0].digest });
  const first = await invoke({ op: 'run' }, 'active');
  check(first.counts.published === 2 && first.counts.manual_ready === 1, 'fixture delivery mismatch');
  const second = await invoke({ op: 'run' }, 'idle');
  check(second.counts.published === 2 && second.counts.manual_ready === 1, 'duplicate delivery');
  const { archive } = await invoke({ op: 'archive' });
  const old = revision;
  await invoke({ op: 'restore', archive, stopped: true });
  const status = await invoke({ op: 'status' });
  check(status.counts.published === 2 && revision.paused && revision.storeId !== old.storeId &&
    revision.epoch === old.epoch + 1, 'restore validation failed');

  const rates = { init: 1, plan: 30, approve: 30, active: 30, idle: 1410, archive: 30 };
  const projection = estimate(Object.entries(rates).map(([name, count]) => ({ count, stats: phases[name] })));
  return { mock: true, codeSha, published: status.counts.published, paused: revision.paused,
    phases, total: counters(), projection };
}

process.umask(0o077);
try {
  console.log(JSON.stringify(await demo(), null, 2));
} catch {
  console.error('Offline exercise stopped. Verify the fixture, command and journal.');
  process.exitCode = 2;
}
