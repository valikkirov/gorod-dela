import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { alias, check, digest, fields, positive } from '../common.mjs';
import { Store } from '../state-store.mjs';
import { applySnapshot, snapshot } from '../migrate.mjs';
import { approve, cancel, pause, reconcile, reviewRestore } from '../operations.mjs';
import { loadConfig, loadQueue } from '../queue.mjs';
import { alertStatus, alertTelegram, resolveAlert } from '../alerts.mjs';
import { summary } from '../report.mjs';
import { dispatch } from '../dispatcher.mjs';
import { mockIO } from '../adapters/mock.mjs';
import { MockObjectStore } from './mock-store.mjs';
import { initJournal, openJournal, restoreJournal } from './journal.mjs';
import { getArchive, getQueue, putArchive, putQueue } from './payload.mjs';

const commands = {
  init: ['initialize', 'config', 'queue'], status: [], plan: [],
  run: [], 'notify-only': ['health'], archive: [], restore: ['archive', 'stopped'],
  repair: ['stopped', 'by', 'note'], approve: ['id', 'by', 'digest'],
  pause: ['target'], resume: ['target'], cancel: ['id'],
  reconcile: ['id', 'by', 'note', 'action', 'attemptId', 'remoteId'],
  'confirm-manual': ['id', 'by', 'note', 'remoteId'], 'resolve-alert': ['by', 'attempt', 'action'],
  'review-restore': ['snapshot', 'by', 'note', 'through'], import: ['confirm'],
};

function revision(head) {
  const { storeId, epoch, sequence, commitId, queueDigest, codeSha, paused, fence } = head;
  return { storeId, epoch, sequence, commitId, queueDigest, codeSha, paused, fence,
    occupied: head.occupied ?? Boolean(head.owner) };
}

// This is an offline assertion by the test harness, not a way of issuing real
// credentials. Bind each mutation to one reviewed command and one starting head.
export function mockPermit(environment, head, command, expiresAt) {
  return { environment, revision: digest(revision(head)), command: digest(command), expiresAt };
}

// Bound even a stalled object request. A timed-out PUT may still have committed:
// discard the session and inspect control/head on the next run.
function bound(promise, signal) {
  return new Promise((resolve, reject) => {
    const stop = () => reject(new Error('mock runner stopped'));
    if (signal.aborted) stop();
    else signal.addEventListener('abort', stop, { once: true });
    Promise.resolve(promise).then(resolve, reject).finally(() => signal.removeEventListener('abort', stop));
  });
}

function client(remote, signal, guard) {
  check(remote instanceof MockObjectStore, 'only mock object storage is enabled');
  const wrap = method => async (...args) => {
    guard();
    const result = await bound(remote[method](...args), signal);
    guard();
    return result;
  };
  return Object.freeze({ get: wrap('get'), putIfAbsent: wrap('putIfAbsent'), putIfMatch: wrap('putIfMatch') });
}

function facade(journal, guard) {
  return Object.freeze({
    read: () => journal.read(),
    transaction: fn => journal.transaction(fn),
    assertCurrent: () => journal.assertCurrent(),
    guard,
  });
}

function offlineIO(session, config, id, onMock) {
  const out = fs.mkdtempSync(path.join(session.dir, 'packages-'));
  const io = mockIO(config, out, {
    alertStoreId: id,
    intercept(url, _init, respond) {
      // Only a method name crosses the fault-injection boundary. The synthetic
      // request, credentials, IDs and body never reach a log or an API.
      const method = new URL(url).pathname.split('/').at(-1);
      const response = respond();
      if (!onMock) return response;
      return bound(onMock(method), session.signal).then(result => result ?? response);
    },
  });
  io.signal = session.signal;
  return io;
}

function readPlan(journal, jobs, clock) {
  const state = journal.read();
  const report = summary(state, jobs, clock());
  return {
    revision: revision(journal.head), counts: report.counts, rows: report.rows,
    alert: alertStatus(state), recovery: state.recoveryHold,
    materials: jobs.map(({ contentId, revision, digest }) => ({ contentId, revision, digest })),
  };
}

function operator(store, jobs, cmd, now, dir) {
  const job = jobs.find(j => (cmd.op === 'approve' ? j.contentId : j.key) === cmd.id);
  switch (cmd.op) {
    case 'approve':
      check(job && job.digest === cmd.digest, 'verify the approved digest');
      return approve(store, job, cmd.by, now);
    case 'cancel':
      check(job, 'unknown delivery');
      return cancel(store, job, now);
    case 'pause':
    case 'resume':
      check(cmd.target === undefined || jobs.some(j => j.targetId === cmd.target), 'unknown destination');
      return pause(store, cmd.op === 'pause', cmd.target, now);
    case 'reconcile':
    case 'confirm-manual':
      check(job, 'unknown delivery');
      return reconcile(store, job, { ...cmd, actor: cmd.by,
        action: cmd.op === 'confirm-manual' ? 'manual' : cmd.action }, now);
    case 'resolve-alert': return resolveAlert(store, cmd, now);
    case 'review-restore': return reviewRestore(store, cmd, now);
    case 'import': {
      // The fixture is fixed. Never read a live v1 path. Only import receipts
      // for a queue provisioned with the exact disabled migration material.
      const data = snapshot('social/v2/fixtures/legacy', now);
      check(digest(jobs.map(j => [j.key, j.digest])) === digest(data.revisions), 'review the migration queue');
      const output = path.join(dir, 'migration');
      return applySnapshot(store, data, output, cmd.confirm, now);
    }
    default: throw new Error('unknown mock operation');
  }
}

async function execute(session, opts, cmd) {
  const { dir, clock, guard } = session;
  const file = path.join(dir, 'journal.sqlite');
  if (cmd.op === 'init') {
    check(cmd.initialize === true, 'explicit new mock environment required');
    // Refuse to re-provision missing payloads in an existing journal. Races
    // between provisioners are decided by the conditional genesis write.
    for (const suffix of ['control/genesis', 'control/head']) {
      try {
        await session.storage.get(session.environment + '/' + suffix);
        throw new Error('mock journal already provisioned');
      } catch (error) {
        if (error.status !== 404) throw error;
      }
    }
    const queueDigest = await putQueue(session, cmd);
    const db = Store.create(path.join(dir, 'initial.sqlite'));
    db.close();
    const head = await initJournal({ ...session, initialize: true, queueDigest }, path.join(dir, 'initial.sqlite'));
    return { revision: revision(head) };
  }
  const journal = await openJournal(session);
  try {
    const head = journal.head;
    const readOnly = cmd.op === 'plan' || cmd.op === 'status';
    if (!readOnly) {
      check(opts.permit?.revision === digest(revision(head)), 'stale or foreign revision');
      check(clock() >= journal.read().lastClock, 'clock behind remote journal');
      if (cmd.op === 'run' || cmd.op === 'notify-only') check(!head.paused, 'remote journal paused');
    }
    if (cmd.op === 'restore') {
      check(cmd.stopped === true && cmd.archive?.storeId === head.storeId &&
        cmd.archive.epoch === head.epoch && cmd.archive.queueDigest === head.queueDigest &&
        cmd.archive.sequence <= head.sequence, 'check archive and stopped executors');
      const restored = await getArchive(session, cmd.archive);
      const restoredJobs = loadQueue(loadConfig(restored.config), restored.queue);
      const next = await restoreJournal({ ...session, expected: head.commitId, stopped: true, jobs: restoredJobs,
        queueDigest: head.queueDigest }, restored.store);
      return { revision: revision(next), snapshot: restored.snapshot };
    }

    const paths = await getQueue(session, head.queueDigest);
    const config = loadConfig(paths.config);
    const load = () => loadQueue(loadConfig(paths.config), paths.queue);
    const jobs = load();
    if (cmd.op === 'resume') check(!journal.read().recoveryHold, 'review restored results first');
    if (cmd.op === 'approve') check(jobs.some(j => j.contentId === cmd.id && j.digest === cmd.digest),
      'approval digest mismatch');
    if (readOnly) {
      const plan = readPlan(journal, jobs, clock);
      await journal.assertCurrent();
      return plan;
    }
    const owner = { runId: opts.runId ?? 'mock', attempt: opts.attempt ?? 1, nonce: randomUUID() };
    const takeover = cmd.op === 'repair' ? { stopped: cmd.stopped, commitId: head.commitId,
      by: cmd.by, note: cmd.note } : undefined;
    if (takeover) check(head.owner, 'no orphaned owner');
    await journal.acquire(owner, takeover);

    const store = facade(journal, guard);
    let result = {};
    if (cmd.op === 'run' || cmd.op === 'notify-only') {
      const io = offlineIO(session, config, head.storeId, opts.onMock);
      const report = cmd.op === 'run' ? await dispatch({ store, load, io, clock }) :
        { ...summary(store.read(), jobs, clock()), health: cmd.health };
      const alert = await alertTelegram(store, io, report, clock);
      result = { counts: report.counts, alert };
    } else if (cmd.op === 'archive') {
      await store.assertCurrent();
      const archive = await putArchive(session, { ...paths, store: file, head: journal.head });
      await store.assertCurrent();
      result = { archive };
    } else if (!takeover) {
      const outcome = await operator(store, jobs, cmd, clock(), dir);
      if (outcome) result.outcome = outcome;
    }

    // Never release in finally. After a fault even the local owner may be stale.
    await journal.release();
    return { ...result, revision: revision(journal.head) };
  } finally { journal.close(); }
}

export async function runOnce(opts, command) {
  fields(opts, ['environment', 'storage', 'key', 'codeSha'],
    ['mirror', 'permit', 'clock', 'signal', 'timeoutMs', 'runId', 'attempt', 'onMock']);
  const { environment, clock = Date.now, timeoutMs = 120000 } = opts;
  check(alias(environment).startsWith('mock-') && positive(timeoutMs) && timeoutMs <= 900000,
    'invalid mock environment or deadline');
  check(Object.hasOwn(commands, command.op), 'unknown mock command');
  fields(command, ['op'], commands[command.op]);
  const cmd = structuredClone(command);
  const controlled = !['init', 'plan', 'status'].includes(cmd.op);
  const started = clock(), end = performance.now() + timeoutMs;
  const originalPermit = controlled && opts.permit && digest(opts.permit);
  const commandDigest = digest(cmd);
  const timer = AbortSignal.timeout(timeoutMs);
  const signal = opts.signal ? AbortSignal.any([timer, opts.signal]) : timer;
  const guard = () => {
    const now = clock();
    check(!signal.aborted && performance.now() < end && now >= started && now - started < timeoutMs,
      'mock runner cancelled, clock changed or deadline expired');
    if (controlled) {
      const p = opts.permit;
      check(p?.environment === environment && p.command === commandDigest && digest(p) === originalPermit &&
        Number.isSafeInteger(p.expiresAt) && now < p.expiresAt, 'mock permit required or expired');
    }
  };
  guard();
  const storage = client(opts.storage, signal, guard);
  check(!opts.mirror || opts.mirror !== opts.storage, 'independent archive store required');
  const mirror = opts.mirror && client(opts.mirror, signal, guard);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'social-b1a-'));
  try {
    const session = { environment, key: opts.key, codeSha: opts.codeSha, storage, mirror, dir, guard, clock, signal };
    const result = await execute(session, opts, cmd);
    guard();
    return result;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
