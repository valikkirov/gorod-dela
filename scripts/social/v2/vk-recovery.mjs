import { check } from './common.mjs';

// A saved public photo ID is sufficient. A temporary upload or an access-key-protected
// attachment cannot be used after the associated private fields have been lost.
export function missingVkMedia(d) {
  if (!d || d.status === 'published' || d.status === 'cancelled') return [];
  const receipts = new Map(d.receipts.map(r => [r.id, r]));
  const missing = new Set(d.lostVk ?? []);
  for (const [id, receipt] of receipts) {
    const match = /^(upload|messages|save)-([0-9]+)$/.exec(id);
    if (!match) continue;
    const i = Number(match[2]);
    const saved = receipts.get('save-' + i);
    if (saved) {
      if (saved.requiresAccessKey && !d.transient?.[saved.id]) missing.add(i);
    } else {
      const current = (d.fallback?.[i] ? 'messages-' : 'upload-') + i;
      if (id === current && !d.transient?.[id]?.fields) missing.add(i);
    }
  }
  return [...missing];
}

export function forgetUploadData(d) {
  // Mark keys on older P0 receipts as well, before stripping the actual secrets.
  for (const r of d.receipts) {
    if (r.id.startsWith('save-') && d.transient?.[r.id]) r.requiresAccessKey = true;
  }
  delete d.transient;
  const lost = missingVkMedia(d);
  if (!lost.length) return;
  d.lostVk = lost;
  if (!d.pending) {
    d.status = 'needs_review';
    d.reason = 'verify_vk_media_after_restore';
  }
}

export function rebuildVk(d, job) {
  const lost = missingVkMedia(d);
  check(job.adapter === 'vk' && d.digest === job.digest && !d.pending && !d.cancelled &&
    !d.receipts.some(r => r.id === 'wall.post') && lost.length &&
    lost.every(i => job.assets[i]), 'verify unresolved attempts and VK media first');
  const removed = new Set(lost.flatMap(i => ['upload-' + i, 'save-' + i, 'messages-' + i]));
  // The append-only journal retains the old IDs and the operator decision.
  d.receipts = d.receipts.filter(r => !removed.has(r.id));
  for (const id of removed) delete d.transient?.[id];
  for (const i of lost) delete d.fallback?.[i];
  delete d.lostVk;
  delete d.reason;
  d.attempt = 0;
  d.status = d.receipts.length ? 'partial' : 'scheduled';
  return lost;
}
