import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { check, digest, iso, parse } from './common.mjs';
import { forgetUploadData, missingVkMedia } from './vk-recovery.mjs';

export function emptyState() {
  return {
    version: 2, approvals: {}, deliveries: {}, pauses: {}, notices: {}, imports: {},
    paused: false, fence: 0, lastClock: 0,
  };
}

const statuses = new Set(['scheduled', 'claimed', 'publishing', 'retry_wait', 'published',
  'partial', 'needs_review', 'blocked', 'cancelled', 'manual_ready']);

function validate(state) {
  check(['mock', 'staging'].includes(state?.profile ?? 'mock') &&
    (state?.profile !== 'staging' || typeof state.id === 'string'), 'invalid store profile');
  check(state?.version === 2 && Number.isSafeInteger(state.fence) && Number.isSafeInteger(state.lastClock)
    && typeof state.paused === 'boolean' && ['approvals', 'deliveries', 'pauses', 'notices', 'imports']
      .every(k => state[k] && Object.getPrototypeOf(state[k]) === Object.prototype), 'invalid store');
  for (const d of Object.values(state.deliveries)) {
    check(d && Array.isArray(d.receipts) && statuses.has(d.status) &&
      d.receipts.every(r => r.id && r.remoteId && Number.isFinite(Date.parse(r.at))) &&
      (!d.pending || (d.pending.id && d.pending.step && d.pending.digest === d.digest)) &&
      (d.status !== 'publishing' || d.pending) &&
      (d.status !== 'published' || d.receipts.length > 0), 'invalid delivery record');
  }
  return state;
}

function envelope(value) {
  return JSON.stringify({ sum: digest(value), value });
}

function unpack(data) {
  const { sum, value } = parse(data);
  check(digest(value) === sum, 'store checksum mismatch');
  return value;
}

export function readBackup(file) {
  check(fs.lstatSync(file).isFile(), 'invalid backup file');
  const contents = unpack(fs.readFileSync(file, 'utf8'));
  validate(contents.state);
  check(Array.isArray(contents.events) && contents.events.every(e => typeof e?.type === 'string') &&
    Object.values(contents.state.deliveries).every(d => !d.transient), 'invalid backup contents');
  return contents;
}

export function quarantine(state, { jobs, legacyExport } = {}) {
  state.paused = true;
  // An old snapshot may precede the very first intent, even for an approved post.
  // Materialize these rows so the operator can record a verified remote result.
  for (const job of jobs ?? []) {
    if (state.approvals[job.contentId]?.digest === job.digest) {
      state.deliveries[job.key] ??= { receipts: [], status: 'scheduled', account: job.account, digest: job.digest };
    }
  }
  for (const d of Object.values(state.deliveries)) {
    delete d.lease;
    if (d.pending) {
      d.status = 'needs_review';
      d.reason = 'unfinished_intent';
    } else if (d.status === 'claimed') {
      d.status = d.receipts.length ? 'partial' : 'scheduled';
    }
    // P0 exports did not distinguish lost private keys from other temporary fields.
    if (legacyExport || (d.reason === 'verify_vk_media_after_restore' && !d.lostVk)) {
      for (const r of d.receipts) if (r.id.startsWith('save-')) r.requiresAccessKey = true;
    }
    if (jobs && ['partial', 'scheduled', 'retry_wait'].includes(d.status)) {
      d.status = 'needs_review';
      d.reason = 'post_snapshot_review';
    }
    if (!d.pending && missingVkMedia(d).length) {
      d.status = 'needs_review';
      d.reason = 'verify_vk_media_after_restore';
    }
  }
}

// One small working set under a SQLite writer lock. Journal rows are append-only.
// All callbacks are synchronous: a transaction never spans HTTP.
export class Store {
  static create(file, backup, profile = 'mock') {
    const { state, events, createdAt } = backup ? readBackup(backup) : { state: emptyState(), events: [] };
    state.profile = backup ? state.profile ?? 'mock' : profile;
    state.id = randomUUID(); // Restoring cannot reuse an old network permit.
    if (backup) {
      quarantine(state, { legacyExport: !createdAt });
      if (state.profile === 'staging') {
        state.approvals = {};
        state.recoveryHold = { snapshot: state.id, from: iso(state.lastClock), restoredAt: iso(Date.now()) };
      }
    }
    validate(state);
    check(Array.isArray(events), 'invalid journal');
    fs.closeSync(fs.openSync(file, 'wx', 0o600));
    const db = new DatabaseSync(file);
    try {
      db.exec('PRAGMA synchronous=FULL; BEGIN IMMEDIATE;' +
        'CREATE TABLE current (id INTEGER PRIMARY KEY CHECK(id=1), payload TEXT NOT NULL);' +
        'CREATE TABLE journal (seq INTEGER PRIMARY KEY, event TEXT NOT NULL);');
      db.prepare('INSERT INTO current VALUES(1, ?)').run(envelope(state));
      const insert = db.prepare('INSERT INTO journal(event) VALUES(?)');
      for (const event of events) insert.run(envelope(event));
      db.exec('COMMIT');
    } finally {
      db.close();
    }
    return new Store(file);
  }

  constructor(file, readOnly = false) {
    check(fs.lstatSync(file).isFile(), 'store missing');
    this.db = new DatabaseSync(file, { readOnly });
    try {
      this.db.exec('PRAGMA busy_timeout=5000; PRAGMA trusted_schema=OFF;');
      if (!readOnly) this.db.exec('PRAGMA synchronous=FULL');
      check(this.db.prepare('PRAGMA quick_check').get().quick_check === 'ok', 'SQLite integrity check failed');
      this.read();
      for (const row of this.db.prepare('SELECT event FROM journal').iterate()) unpack(row.event);
    } catch (error) {
      this.close();
      throw error;
    }
  }

  read() {
    return validate(unpack(this.db.prepare('SELECT payload FROM current WHERE id=1').get().payload));
  }

  events() {
    return this.db.prepare('SELECT event FROM journal ORDER BY seq').all().map(row => unpack(row.event));
  }

  lastEvent() {
    return this.db.prepare('SELECT max(seq) AS n FROM journal').get().n;
  }

  transaction(fn) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const state = this.read();
      const emit = event => this.db.prepare('INSERT INTO journal(event) VALUES(?)').run(envelope(event));
      const out = fn(state, emit);
      check(!out?.then, 'async transaction');
      this.db.prepare('UPDATE current SET payload=? WHERE id=1').run(envelope(validate(state)));
      this.db.exec('COMMIT');
      return out;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  export(file, now = Date.now()) {
    this.db.exec('BEGIN');
    try {
      const state = this.read();
      const events = this.events();
      // Temporary VK upload data and private attachment keys cannot leave this host.
      for (const d of Object.values(state.deliveries)) forgetUploadData(d);
      fs.writeFileSync(file, envelope({ state, events, createdAt: iso(now) }),
        { flag: 'wx', mode: 0o600, flush: true });
    } finally {
      this.db.exec('ROLLBACK');
    }
  }

  close() {
    this.db.close();
  }
}
