import { alias, check, digest, fields, parse, sha, utc } from './common.mjs';
import { privateText } from './private-files.mjs';

// Rehearsal on a paused copy only. Neither passing nor failing this check can
// change rights, unpause a store, invoke a workflow or return production keys.
export function transition(store, copy, options, now) {
  store.db.exec('BEGIN');
  try {
    const state = store.read();
    const events = store.events();
    check(state.profile === 'mock' && state.paused && !state.recoveryHold && !state.telegramAlert?.attempt &&
      now >= state.lastClock && !Object.keys(state.approvals).length, 'use a paused migration copy');
    const imported = Object.keys(state.imports).at(-1);
    check(imported && (options.switch === 'v1' || imported === copy.report.hash), 'verify final v1 delta import');
    const rows = new Map(copy.rows.map(r => [r.contentId + '/' + r.targetId, r]));
    check(rows.size === Object.keys(state.deliveries).length, 'review unmatched ledger entries');
    for (const [key, d] of Object.entries(state.deliveries)) {
      const row = rows.get(key);
      check(row && d.legacy && d.fingerprint === row.fingerprint && !d.lease && !d.pending &&
        ['published', 'scheduled'].includes(d.status), 'unfinished or unmatched delivery');
      if (d.status === 'published') {
        const receipt = d.receipts.at(-1);
        check(row.receipt && digest(row.receipt.remoteId) === digest(receipt.remoteId) &&
          utc(row.receipt.at) === utc(receipt.at), 'incompatible v1 receipt');
      } else {
        check(!row.receipt && !d.receipts.length && (options.switch !== 'v1' || row.status === 'draft'),
          'exclude uncertain or overdue v1 work before rollback');
      }
    }
    const proof = { imported, legacy: copy.report.hash, ledger: digest([state, events]) };
    if (!options.record && !options.confirm && !options.evidence) return { ...proof, productionAllowed: false };
    const text = privateText(options.record);
    check(sha(text) === options.confirm, 'confirm exact transition record');
    const record = parse(text);
    fields(record, ['version', 'owner', 'approvedAt', 'to', 'imported', 'legacy', 'ledger', 'outgoing',
      'ownerApproved', 'platformsChecked', 'incomingStopped', 'backupVerified', 'evidenceSha256']);
    const { outgoing } = record;
    fields(outgoing, ['name', 'scheduleDisabled', 'manualDisabled', 'drained', 'rightsRevoked']);
    alias(record.owner);
    const approved = utc(record.approvedAt);
    check(record.version === 1 && ['v2', 'v1'].includes(options.switch) && options.switch === record.to &&
      outgoing.name === (record.to === 'v2' ? 'v1' : 'v2') &&
      [record.ownerApproved, record.platformsChecked, record.incomingStopped, record.backupVerified,
        outgoing.scheduleDisabled, outgoing.manualDisabled, outgoing.drained, outgoing.rightsRevoked]
        .every(value => value === true), 'both publishers must be stopped and outgoing rights revoked');
    check(approved <= now && now - approved <= 3600000 && approved >= state.lastClock &&
      approved >= utc(state.imports[imported]) && sha(privateText(options.evidence)) === record.evidenceSha256 &&
      Object.keys(proof).every(k => record[k] === proof[k]), 'stale transition evidence');
    return { rehearsal: record.to, verified: true, productionAllowed: false };
  } finally {
    store.db.exec('ROLLBACK');
  }
}
