import { check, iso } from './common.mjs';
import { plan } from './scheduler.mjs';

export function summary(state, jobs, now) {
  const rows = plan(state, jobs, now);
  const seen = new Set(rows.map(r => r.key));
  for (const [key, d] of Object.entries(state.deliveries)) {
    if (!seen.has(key)) rows.push({ key, status: d.pending ? 'needs_review' : d.status, reason: 'outside_queue' });
  }
  const counts = { total: rows.length, upcoming: 0, approved: 0, published: 0, partial: 0, blocked: 0,
    expired: 0, needs_review: 0, manual_ready: 0, draft: 0, cancelled: 0, scheduled: 0, retry_wait: 0, claimed: 0, publishing: 0 };
  const reasons = {};
  const content = {};
  for (const row of rows) {
    if (row.approved) counts.approved++;
    if (row.scheduledAt && Date.parse(row.scheduledAt) > now && !['cancelled', 'published'].includes(row.status)) counts.upcoming++;
    if (Object.hasOwn(counts, row.status)) counts[row.status]++;
    if (row.partial && row.status !== 'partial') counts.partial++;
    reasons[row.reason] = (reasons[row.reason] ?? 0) + 1;
    const id = row.key.split('/')[0];
    (content[id] ??= []).push(row.status);
    const d = state.deliveries[row.key];
    if (d?.pending) row.attemptId = d.pending.id;
  }
  for (const [id, statuses] of Object.entries(content)) {
    content[id] = statuses.includes('needs_review') ? 'needs_review' :
      statuses.every(s => s === statuses[0]) ? statuses[0] :
        statuses.every(s => ['published', 'manual_ready'].includes(s)) ? 'manual_ready' :
          statuses.includes('published') ? 'partial' : 'mixed';
  }
  return { at: iso(now), paused: state.paused, queueEmpty: jobs.length === 0, counts, reasons, content, rows };
}

// A private sink is injected separately. Failure must not unwind a delivery transaction.
export async function notify(store, report, sink) {
  if (!sink) return;
  check(!store.assertCurrent, 'remote alerts require a journalled attempt');
  const issues = report.rows.filter(r => ['blocked', 'needs_review', 'partial', 'expired', 'retry_wait'].includes(r.status));
  if (report.queueEmpty || !report.rows.length) issues.push({ key: 'queue', reason: 'empty' });
  const alerts = issues.map(({ key, reason }) => ({ key, reason }));
  const fresh = await store.transaction(state => {
    const old = state.notices;
    state.notices = Object.fromEntries(alerts.map(a => [a.key, a.reason]));
    return alerts.filter(a => old[a.key] !== a.reason);
  });
  for (const alert of fresh) {
    try {
      await sink(alert);
    } catch {
      await store.transaction(state => { delete state.notices[alert.key]; });
    }
  }
}
