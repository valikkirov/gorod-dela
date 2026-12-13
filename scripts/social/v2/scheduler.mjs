import { check, iso, local } from './common.mjs';
import { missingVkMedia } from './vk-recovery.mjs';

export function checkClock(state, now) {
  iso(now);
  check(now >= state.lastClock, 'clock went backwards');
}

function midnightAfter(ms, zone) {
  const day = local(ms, zone).slice(0, 10);
  let lo = ms, hi = ms + 48 * 3600000;
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2);
    if (local(mid, zone).startsWith(day)) lo = mid;
    else hi = mid;
  }
  return hi;
}

// Reserve capacity for active workers too. A single multi-step delivery counts only once.
function nextSlot(state, job, now, reservations) {
  const { account, limits, dest } = job;
  const times = [...reservations];
  for (const [key, d] of Object.entries(state.deliveries)) {
    if (key === job.key || d.account !== account) continue;
    const active = d.lease?.until > now;
    const at = active ? now : d.pending?.public ? Date.parse(d.pending.at) : d.publicAt;
    if (at !== undefined) times.push(at);
  }
  const today = local(now, dest.timezone).slice(0, 10);
  const daily = times.filter(t => local(t, dest.timezone).startsWith(today)).length;
  let next = daily >= limits.perDay ? midnightAfter(now, dest.timezone) : now;
  for (const t of times) next = Math.max(next, t + limits.intervalMinutes * 60000);
  return next;
}

export function decision(state, job, now, { fence, count = 0, reservations = [] } = {}) {
  checkClock(state, now);
  const d = state.deliveries[job.key] ?? {};
  const a = state.approvals[job.contentId];
  const approved = a?.digest === job.digest && a.revision === job.revision &&
    ['in_review', 'approved'].includes(job.status);
  const held = d.lease?.until > now;
  const partial = Boolean(d.receipts?.length && !['published', 'manual_ready'].includes(d.status));
  const row = (status, reason, next) => ({
    key: job.key, status, approved, partial, reason,
    scheduledAt: iso(job.start), local: local(job.start, job.timezone), timezone: job.timezone,
    expiresAt: iso(job.end), limits: job.limits, nextAttempt: next == null ? null : iso(next),
    steps: job.steps.map(s => s.id), completed: d.receipts?.map(s => s.id) ?? [],
  });
  if (d.status === 'published') return row('published', 'confirmed');
  if (job.adapter === 'vk' && d.receipts && !d.pending && missingVkMedia(d).length) {
    return row('needs_review', 'verify_vk_media_after_restore');
  }
  if (d.pending || d.status === 'needs_review') {
    return d.pending && held ? row('publishing', 'in_flight') : row('needs_review', d.reason ?? 'unfinished_intent');
  }
  if (d.status === 'manual_ready') return row('manual_ready', 'awaiting_confirmation');
  if (fence !== undefined && (!held || d.lease.fence !== fence)) return row('blocked', 'lost_lease');
  if (held && fence === undefined) return row('claimed', 'busy', d.lease.until);
  if (job.status === 'cancelled' || d.cancelled || d.status === 'cancelled') return row('cancelled', 'cancelled');
  if (d.status === 'blocked') return row('blocked', d.reason);
  if (now >= job.end) return row('expired', 'window_closed');
  if (d.digest && d.digest !== job.digest && partial) return row('needs_review', 'partial_revision_changed');
  if (job.status === 'draft') return row('draft', 'draft');
  if (state.recoveryHold || state.paused || state.pauses[job.targetId] || !job.dest.enabled) return row('blocked', 'paused');
  if (!approved) return row('blocked', a ? 'revision_changed' : 'not_approved');
  if (job.start > now) return row('scheduled', 'future', job.start);
  if (d.next > now) return row(partial ? 'partial' : 'retry_wait', 'backoff', d.next < job.end ? d.next : null);
  if (count >= job.limits.perRun) return row('scheduled', 'per_run');
  const next = nextSlot(state, job, now, reservations);
  if (next > now) return row('scheduled', 'account_limit', next < job.end ? next : null);
  return row(partial ? 'partial' : 'scheduled', 'ready', now);
}

export function ordered(jobs) {
  return [...jobs].sort((a, b) => a.start - b.start || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}

export function plan(state, jobs, now) {
  checkClock(state, now);
  const used = new Map();
  return ordered(jobs).map(job => {
    const times = used.get(job.account) ?? [];
    const row = decision(state, job, now, { count: times.length, reservations: times });
    if (row.reason === 'ready') used.set(job.account, [...times, now]);
    return row;
  });
}
