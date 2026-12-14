import { randomUUID } from 'node:crypto';
import { check, iso } from './common.mjs';
import { decision, ordered } from './scheduler.mjs';
import { confirm, tick } from './operations.mjs';
import { adapters } from './adapters/index.mjs';
import { backoff, BarrierFailure } from './adapters/http.mjs';
import { isMockIO } from './adapters/mock.mjs';
import { notify, summary } from './report.mjs';

function recover(state, emit, now) {
  for (const [key, d] of Object.entries(state.deliveries)) {
    if (d.lease && d.lease.until <= now) {
      delete d.lease;
      if (d.pending) {
        d.status = 'needs_review';
        d.reason = 'unfinished_intent';
        if (d.pending.public) d.publicAt = Date.parse(d.pending.at);
        emit({ type: 'needs_review', key, id: d.pending.id, at: iso(now) });
      }
    }
  }
}

function claim(store, job, clock, count, ttl) {
  return store.transaction((state, emit) => {
    const now = tick(state, clock());
    recover(state, emit, now);
    if (decision(state, job, now, { count }).reason !== 'ready') return;
    const d = state.deliveries[job.key] ??= { receipts: [] };
    Object.assign(d, { account: job.account, digest: job.digest, status: 'claimed',
      lease: { until: now + ttl, fence: ++state.fence } });
    emit({ type: 'claimed', key: job.key, fence: d.lease.fence, at: iso(now) });
    return d.lease.fence;
  });
}

function failed(state, d, job, step, error, now, rand) {
  const { category, retryAfter } = error;
  d.reason = category;
  if (category === 'unknown') {
    d.status = 'needs_review';
    if (step.public) d.publicAt = now;
    return; // Preserve the pending attempt for the operator.
  }
  if (category === 'auth') state.pauses[job.targetId] = true;
  delete d.pending;
  if (category === 'retry' && d.attempt < job.retry.attempts) {
    d.next = now + backoff(job.retry, d.attempt, retryAfter, rand);
    d.status = d.receipts.length ? 'partial' : 'retry_wait';
  } else {
    d.status = 'blocked';
  }
}

async function deliver(ctx, job, fence, ttl) {
  const { store, clock, io, load, rand } = ctx;
  const { key } = job;
  const adapter = adapters[job.adapter];
  for (;;) {
    const delivery = store.read().deliveries[key];
    const planned = job.steps.find(s => !delivery.receipts.some(r => r.id === s.id));
    const step = adapter.nextStep ? adapter.nextStep(planned, delivery) : planned;
    check(step, 'step mismatch');
    let attempt, stopped = false;
    // The local callback is always synchronous. In a remote session its return
    // value is only available after the checkpoint and head have been verified.
    async function before(write) {
      const current = load().find(j => j.key === key);
      const ok = await store.transaction((state, emit) => {
        const now = tick(state, clock());
        const d = state.deliveries[key];
        if (d?.lease?.fence !== fence) return false;
        if (io.signal?.aborted || current?.digest !== job.digest || decision(state, job, now, { fence }).reason !== 'ready') {
          delete d.lease;
          if (d.status === 'claimed') d.status = d.receipts.length ? 'partial' : 'scheduled';
          return false;
        }
        if (write) {
          check(!attempt, 'one intent per step');
          attempt = randomUUID();
          d.attempt = (d.attempt ?? 0) + 1;
          d.pending = { id: attempt, step: step.id, public: Boolean(step.public), at: iso(now), number: d.attempt, digest: job.digest, fence };
          d.status = 'publishing';
          d.lease.until = now + ttl;
          emit({ type: 'attempt_started', key, ...d.pending });
        }
        return true;
      });
      stopped = !ok;
      check(ok, 'delivery stopped');
      if (!store.assertCurrent) return;
      await store.assertCurrent();
      return () => {
        check(load().find(j => j.key === key)?.digest === job.digest, 'remote job changed');
        const state = store.read();
        const d = state.deliveries[key];
        let view = state;
        if (write) {
          check(d?.pending?.id === attempt && d.pending.fence === fence && d.pending.step === step.id &&
            d.pending.digest === job.digest && d.status === 'publishing', 'unconfirmed remote intent');
          // Re-evaluate the ordinary scheduler on the detached copy, ignoring
          // only this exact intent. Never clear pending in the journal.
          view = { ...state, deliveries: { ...state.deliveries, [key]: { ...d, pending: undefined } } };
        }
        check(decision(view, job, clock(), { fence }).reason === 'ready', 'remote delivery no longer permitted');
        check(isMockIO(io), 'remote session requires closed mock transport');
        store.guard();
      };
    }

    let result, error;
    try {
      result = await adapter.executeStep({ job, step, delivery, io, before, clock });
      check(attempt && result?.remoteId, 'missing intent or receipt');
    } catch (err) {
      if (err instanceof BarrierFailure) {
        if (stopped) return;
        throw err.cause;
      }
      error = adapter.normalizeError(err, Boolean(attempt));
    }
    // Never catch a failed commit as an API refusal. Stop the entire run.
    const more = await store.transaction((state, emit) => {
      const now = tick(state, clock());
      const d = state.deliveries[key];
      const entry = { key, at: iso(now), step: step.id, id: attempt, fence };
      if (d?.lease?.fence !== fence || d.pending?.id !== attempt) {
        if (result) emit({ ...entry, type: 'late_confirmation', remoteId: result.remoteId });
        return false;
      }
      if (error?.category === 'fallback') {
        d.fallback ??= {};
        d.fallback[step.asset] = true;
        d.status = 'partial';
        d.attempt = 0;
        delete d.pending;
        emit({ ...entry, type: 'vk_fallback' });
      } else if (error) {
        if (!attempt) d.attempt = (d.attempt ?? 0) + 1;
        failed(state, d, job, step, error, now, rand);
        emit({ ...entry, type: d.status, reason: d.reason });
      } else {
        const receipt = confirm(d, step, result, now);
        delete d.pending;
        emit({ ...entry, type: 'confirmed', receipt });
      }
      if (d.cancelled && !d.pending && !['published', 'manual_ready'].includes(d.status)) d.status = 'cancelled';
      if (d.status !== 'partial' || d.next || d.lease.until <= now) {
        delete d.lease;
        return false;
      }
      d.lease.until = now + ttl;
      return true;
    });
    if (!more) return;
  }
}

export async function dispatch({ store, load, io, clock = Date.now, rand = Math.random, leaseMs, sink }) {
  if (store.assertCurrent) check(!sink && isMockIO(io), 'remote session requires closed mock transport');
  const jobs = ordered(load());
  const state = store.read();
  check(io.staging ? state.profile === 'staging' && state.id === io.storeId :
    (state.profile ?? 'mock') === 'mock', 'wrong store profile');
  for (const job of jobs) io.checkJob?.(job);
  const used = new Map();
  await store.transaction((state, emit) => recover(state, emit, tick(state, clock())));
  for (const job of jobs) {
    if (io.signal?.aborted) break;
    const count = used.get(job.account) ?? 0;
    // Avoid uploading a full checkpoint for every ineligible row. claim still
    // checks eligibility inside the transaction before granting a lease.
    if (store.assertCurrent && decision(store.read(), job, clock(), { count }).reason !== 'ready') continue;
    const ttl = leaseMs ?? Math.max(60000, job.retry.timeoutMs * 2);
    const fence = await claim(store, job, clock, count, ttl);
    if (fence === undefined) continue;
    used.set(job.account, count + 1);
    await deliver({ store, load, io, clock, rand }, job, fence, ttl);
  }
  const report = summary(store.read(), load(), clock());
  await notify(store, report, sink);
  return report;
}
