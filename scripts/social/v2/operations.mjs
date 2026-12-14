import { alias, check, digest, iso } from './common.mjs';
import { checkClock } from './scheduler.mjs';
import { missingVkMedia, rebuildVk } from './vk-recovery.mjs';

export function tick(state, now) {
  checkClock(state, now);
  state.lastClock = now;
  return now;
}

export function approve(store, job, actor, now) {
  alias(actor);
  check(job && ['in_review', 'approved'].includes(job.status), 'submit a revision for review first');
  return store.transaction((state, emit) => {
    tick(state, now);
    const previous = state.approvals[job.contentId];
    check(!previous || previous.revision < job.revision ||
      (previous.revision === job.revision && previous.digest === job.digest), 'increment revision before approval');
    const approval = { digest: job.digest, revision: job.revision, approvedBy: actor, approvedAt: iso(now) };
    state.approvals[job.contentId] = approval;
    emit({ type: 'approved', contentId: job.contentId, ...approval });
  });
}

export function pause(store, paused, target, now) {
  return store.transaction((state, emit) => {
    check(paused || !state.recoveryHold, 'verify post-snapshot deliveries before resuming');
    if (target) state.pauses[alias(target)] = paused;
    else state.paused = paused;
    emit({ type: paused ? 'paused' : 'resumed', target, at: iso(now) });
  });
}

export function reviewRestore(store, { snapshot, by, note, through }, now) {
  alias(by);
  return store.transaction((state, emit) => {
    const hold = state.recoveryHold;
    check(state.paused && hold && hold.snapshot === snapshot && note?.trim() &&
      through >= Date.parse(hold.from) && through >= Date.parse(hold.restoredAt) &&
      through >= state.lastClock && through <= now && !state.telegramAlert?.attempt &&
      Object.values(state.deliveries).every(d => !d.pending && !d.lease && d.status !== 'needs_review' &&
        !missingVkMedia(d).length),
    'review every delivery since this snapshot');
    emit({ type: 'restore_reviewed', snapshot, by, through: iso(through), noteHash: digest(note), at: iso(now) });
    delete state.recoveryHold; // Explicit resume and per-delivery reconciliation remain separate.
  });
}

export function cancel(store, job, now) {
  return store.transaction((state, emit) => {
    const d = state.deliveries[job.key] ??= { account: job.account, receipts: [] };
    check(!['published', 'manual_ready', 'needs_review'].includes(d.status), 'cannot cancel this delivery');
    d.cancelled = true;
    if (!d.pending) d.status = 'cancelled';
    emit({ type: 'cancelled', key: job.key, at: iso(now) });
  });
}

export function confirm(d, step, result, now) {
  const receipt = {
    id: step.id, remoteId: result.remoteId, remoteUrl: result.remoteUrl,
    at: iso(now), attempt: d.attempt, attemptId: d.pending?.id,
  };
  if (step.id.startsWith('save-') && result.transient) receipt.requiresAccessKey = true;
  d.receipts.push(receipt);
  for (const id of result.consumed ?? []) {
    if (d.transient) delete d.transient[id];
  }
  if (d.transient && !Object.keys(d.transient).length) delete d.transient;
  if (result.transient) (d.transient ??= {})[step.id] = result.transient;
  if (step.public) d.publicAt = now;
  d.attempt = 0;
  delete d.next;
  delete d.reason;
  d.status = step.last ? (step.manual ? 'manual_ready' : 'published') : 'partial';
  if (d.status === 'published') delete d.transient;
  return receipt;
}

// A lease timeout never proves the absence of a remote publication.
export function reconcile(store, job, { action, actor, note, remoteId, attemptId }, now) {
  alias(actor);
  check(typeof note === 'string' && note.trim().length > 0 && note.length <= 500, 'operator explanation required');
  const validId = typeof remoteId === 'string' &&
    (/^[a-zA-Z0-9_-]+(?:,[0-9]+)*$/.test(remoteId) || /^https:\/\/(?:vk\.ru|vk\.com|t\.me)\/[\w/-]+$/.test(remoteId));
  return store.transaction((state, emit) => {
    tick(state, now);
    const d = state.deliveries[job.key];
    check(d && !(d.lease?.until > now) && d.status !== 'published', 'missing, active or confirmed delivery');
    check(!d.pending || attemptId === d.pending.id, 'exact attempt ID required');
    let rebuilt;
    if (action === 'rebuild-vk') {
      rebuilt = rebuildVk(d, job);
    } else if (action === 'manual') {
      check(d.status === 'manual_ready' && validId, 'manual receipt required');
      confirm(d, { id: 'manual-confirmed', public: true, last: true }, { remoteId }, now);
    } else if (action === 'published') {
      check((d.status === 'needs_review' || d.pending) && validId, 'verified publication required');
      confirm(d, { id: 'verified', public: true, last: true }, { remoteId }, now);
    } else if (action === 'step') {
      check(d.pending && d.digest === job.digest && validId, 'verify exact attempt');
      const step = job.steps.find(s => s.id === d.pending.step);
      check(step?.public && !step.manual, 'only public API steps support remote confirmation');
      confirm(d, step, { remoteId }, now);
    } else {
      check(action === 'absent' && (d.pending || ['needs_review', 'blocked'].includes(d.status)),
        'confirm absence for the exact attempt');
      check(!d.receipts.length || d.digest === job.digest, 'cannot rewrite a partial delivery');
      d.status = d.receipts.length ? 'partial' : 'scheduled';
      d.attempt = 0;
      if (!d.receipts.length) delete d.publicAt;
      delete d.reason;
      delete d.next;
    }
    const resolved = d.pending?.id;
    delete d.pending;
    delete d.lease;
    emit({ type: 'reconciled', key: job.key, action, at: iso(now), actor, attemptId: resolved, rebuilt,
      remoteId: ['published', 'step', 'manual'].includes(action) ? remoteId : undefined,
      noteHash: digest(note.trim()) });
  });
}
