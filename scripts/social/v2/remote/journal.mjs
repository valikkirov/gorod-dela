import fs from 'node:fs';
import path from 'node:path';
import { createCipheriv, createDecipheriv, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { alias, check, digest, fields, iso, parse, positive, sha } from '../common.mjs';
import { Store, quarantine } from '../state-store.mjs';
import { privatePath } from '../private-files.mjs';

const maxBytes = 128 * 1024 * 1024;
const hash = /^[a-f0-9]{64}$/;
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const validTag = tag => typeof tag === 'string' && tag.length && tag.length <= 512 && tag !== '*';
const pack = object => Buffer.from(JSON.stringify(object));
const mac = (key, bytes) => createHmac('sha256', key).update(bytes).digest();

function context({ storage, key, environment, codeSha, dir, guard, clock = Date.now }) {
  alias(environment);
  check(Buffer.isBuffer(key) && key.length === 32 && /^[0-9a-f]{40}$/.test(codeSha),
    'mock encryption key and code revision required');
  const prefix = environment + '/';
  return {
    storage, environment, codeSha, dir: privatePath(dir, true), clock, prefix, key: prefix + 'control/head',
    signing: mac(key, 'journal/head/' + environment), encryption: mac(key, 'journal/sqlite/' + environment),
    guard(head) {
      const result = guard?.(structuredClone(head));
      check(result !== false && !result?.then, 'synchronous journal guard required');
    },
  };
}

function checkOwner(owner) {
  fields(owner, ['runId', 'attempt', 'nonce']);
  alias(owner.runId);
  check(positive(owner.attempt) && uuid.test(owner.nonce), 'invalid mock owner');
}

// No connection or SQLite transaction crosses an await. Checkpoint the closed,
// private rollback-journal database, never just the main file of an active WAL.
function closedFile(file) {
  const size = fs.statSync(privatePath(file)).size;
  check(size > 0 && size <= maxBytes - 28 &&
    !['-wal', '-shm', '-journal'].some(s => fs.existsSync(file + s)), 'expected closed bounded SQLite');
  const bytes = fs.readFileSync(file);
  check(bytes.length === size, 'SQLite changed during read');
  return bytes;
}

function local(file, mutate, expected) {
  const before = closedFile(file);
  if (expected) check(sha(before) === expected, 'local journal differs from confirmed checkpoint');
  const db = new Store(file, !mutate);
  let state, events, result;
  try {
    if (mutate) result = db.transaction(mutate);
    state = db.read();
    events = db.events();
    check(state.profile === 'mock' && uuid.test(state.id), 'mock SQLite required');
  } finally { db.close(); }
  const bytes = closedFile(file);
  if (!mutate) check(bytes.equals(before), 'SQLite changed during verification');
  return { state, events, bytes, result };
}

function encrypt(ctx, metadata, bytes) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', ctx.encryption, iv);
  cipher.setAAD(pack(metadata));
  return Buffer.concat([iv, cipher.update(bytes), cipher.final(), cipher.getAuthTag()]);
}

function decrypt(ctx, { checkpoint, signature, ...metadata }, data) {
  check(data.length > 28 && data.length <= maxBytes && checkpoint.sha256 === sha(data), 'checkpoint checksum mismatch');
  const decipher = createDecipheriv('aes-256-gcm', ctx.encryption, data.subarray(0, 12));
  decipher.setAAD(pack(metadata));
  decipher.setAuthTag(data.subarray(-16));
  const bytes = Buffer.concat([decipher.update(data.subarray(12, -16)), decipher.final()]);
  check(sha(bytes) === metadata.databaseSha256, 'SQLite hash mismatch');
  return bytes;
}

async function get(ctx, key, max = 16384) {
  const { data, etag } = await ctx.storage.get(key);
  check(Buffer.isBuffer(data) && data.length && data.length <= max && validTag(etag), 'invalid object response');
  return { data, etag };
}

// Only a lost reply permits read-back resolution. A 409/412 never triggers
// a retry or a conditional write against a newer ETag.
async function put(ctx, key, data, expected) {
  let tag;
  try {
    const reply = expected === undefined ? await ctx.storage.putIfAbsent(key, data) :
      await ctx.storage.putIfMatch(key, data, expected);
    check(validTag(reply.etag), 'missing write version');
    tag = reply.etag;
  } catch (error) {
    if (error.code !== 'TIMEOUT' || error.status) throw error;
  }
  const object = await get(ctx, key, data.length);
  check((tag === undefined || tag === object.etag) && expected !== object.etag && data.equals(object.data),
    'cannot prove exact remote commit');
  return { ...object, ref: { key, etag: object.etag, sha256: sha(object.data) } };
}

function parseHead(ctx, data) {
  const head = parse(data.toString('utf8'));
  const { signature, ...signed } = head;
  check(hash.test(signature) && timingSafeEqual(mac(ctx.signing, pack(signed)), Buffer.from(signature, 'hex')) &&
    data.equals(pack(head)), 'invalid head signature');
  check(head.schema === 2 && head.environment === ctx.environment && head.codeSha === ctx.codeSha &&
    uuid.test(head.storeId) && uuid.test(head.commitId) && hash.test(head.databaseSha256) &&
    hash.test(head.queueDigest) && positive(head.sequence) && positive(head.epoch) &&
    Number.isSafeInteger(head.fence) && head.fence >= 0 && typeof head.paused === 'boolean' &&
    head.checkpoint.key === ctx.prefix + 'checkpoints/' + head.commitId && validTag(head.checkpoint.etag) &&
    hash.test(head.checkpoint.sha256) && (head.sequence === 1 ? head.previous === null :
      head.previous.key.startsWith(ctx.prefix + 'history/') && validTag(head.previous.etag) &&
      hash.test(head.previous.sha256)), 'invalid head metadata');
  if (head.owner !== null) checkOwner(head.owner);
  return head;
}

async function current(ctx, revision) {
  const { data, etag } = await get(ctx, ctx.key);
  check(etag === revision.etag && sha(data) === revision.history.sha256, 'journal ownership or revision changed');
  ctx.guard(revision.head);
}

// Each candidate has immutable signed history before its CAS. A candidate is
// authoritative only if reachable from control/head. Pin the observed version
// before replacing it, so replaying a previously signed head with a fresh ETag
// cannot authorize a writer. A failed CAS leaves the original pin reusable.
async function versionPin(ctx, revision, create) {
  const key = ctx.prefix + 'history/versions/' + revision.head.commitId;
  const bytes = mac(ctx.signing, pack([revision.history.sha256, revision.etag]));
  try {
    const pin = await get(ctx, key);
    check(pin.data.equals(bytes), 'replayed head version');
  } catch (error) {
    if (error.status !== 404) throw error;
    if (create) await put(ctx, key, bytes);
  }
}

// Hydration is bounded to one predecessor, not a scan of all checkpoints.
async function checkPrevious(ctx, head) {
  if (!head.previous) {
    check(head.epoch === 1 && head.fence === 0 && head.owner === null, 'invalid initial revision');
    return;
  }
  const { key, etag, sha256 } = head.previous;
  const previous = await get(ctx, key);
  check(etag === previous.etag && sha(previous.data) === sha256, 'previous revision mismatch');
  const before = parseHead(ctx, previous.data);
  const recovery = head.epoch !== before.epoch;
  const acquire = head.owner && head.owner.nonce !== before.owner?.nonce;
  check(key === ctx.prefix + 'history/' + before.commitId && head.commitId !== before.commitId &&
    head.sequence === before.sequence + 1 && head.queueDigest === before.queueDigest &&
    head.fence === before.fence + (acquire || recovery ? 1 : 0) &&
    (!head.owner || acquire || digest(head.owner) === digest(before.owner)) &&
    (recovery ? head.epoch === before.epoch + 1 && head.storeId !== before.storeId && head.paused && !head.owner :
      head.storeId === before.storeId), 'invalid journal transition');
}

async function hydrate(ctx, file, { expected, queueDigest }) {
  const { data, etag } = await get(ctx, ctx.key);
  const head = parseHead(ctx, data);
  check((expected === undefined || head.commitId === expected) &&
    (queueDigest === undefined || head.queueDigest === queueDigest), 'unexpected journal revision or queue');
  ctx.guard(head);
  const key = ctx.prefix + 'history/' + head.commitId;
  const history = await get(ctx, key);
  check(history.data.equals(data), 'missing matching history');
  const revision = { head, etag, history: { key, etag: history.etag, sha256: sha(data) } };
  await checkPrevious(ctx, head);
  await versionPin(ctx, revision, false);
  const object = await get(ctx, head.checkpoint.key, maxBytes);
  check(object.etag === head.checkpoint.etag, 'checkpoint version mismatch');
  fs.writeFileSync(file, decrypt(ctx, head, object.data), { flag: 'wx', mode: 0o600, flush: true });
  const image = local(file, null, head.databaseSha256);
  check(image.state.id === head.storeId && image.state.paused === head.paused, 'checkpoint identity mismatch');
  await current(ctx, revision);
  return { revision, image };
}

async function publish(ctx, image, previous, { owner, epoch, fence, queueDigest }) {
  const metadata = {
    schema: 2, environment: ctx.environment, storeId: image.state.id, epoch, sequence: (previous?.head.sequence ?? 0) + 1,
    commitId: randomUUID(), previous: previous?.history ?? null, queueDigest, codeSha: ctx.codeSha,
    owner, fence, paused: image.state.paused, databaseSha256: sha(image.bytes),
  };
  check(hash.test(queueDigest) && positive(metadata.sequence) && positive(epoch) &&
    Number.isSafeInteger(fence), 'invalid commit metadata');
  ctx.guard(previous?.head ?? metadata);
  if (previous) await versionPin(ctx, previous, true);
  const encrypted = encrypt(ctx, metadata, image.bytes);
  const checkpoint = await put(ctx, ctx.prefix + 'checkpoints/' + metadata.commitId, encrypted);
  const signed = { ...metadata, checkpoint: checkpoint.ref };
  check(decrypt(ctx, signed, checkpoint.data).equals(image.bytes), 'checkpoint verification failed');
  const head = { ...signed, signature: mac(ctx.signing, pack(signed)).toString('hex') };
  const bytes = pack(head);
  parseHead(ctx, bytes);
  const history = await put(ctx, ctx.prefix + 'history/' + metadata.commitId, bytes);
  if (previous) await current(ctx, previous);
  ctx.guard(previous?.head ?? head);
  const { etag } = await put(ctx, ctx.key, bytes, previous?.etag);
  ctx.guard(head);
  return { head, etag, history: history.ref };
}

export async function initJournal(options, preparedDbPath) {
  const ctx = context(options);
  check(options.initialize === true && hash.test(options.queueDigest), 'explicit mock initialization required');
  const image = local(preparedDbPath);
  // A vanished head is never an empty namespace. A failed genesis must be inspected.
  const marker = pack({ schema: 2, storeId: image.state.id, nonce: randomUUID() });
  ctx.guard({ storeId: image.state.id, queueDigest: options.queueDigest });
  await put(ctx, ctx.prefix + 'control/genesis', marker);
  return (await publish(ctx, image, null, { epoch: 1, fence: 0, owner: null, queueDigest: options.queueDigest })).head;
}

function takeover(state, emit, approval, now) {
  alias(approval.by);
  check(approval.note?.trim(), 'record why the old writer is stopped');
  for (const d of Object.values(state.deliveries)) {
    delete d.lease;
    if (d.pending) {
      d.status = 'needs_review';
      d.reason = 'unfinished_intent';
      if (d.pending.public) d.publicAt = Date.parse(d.pending.at);
    } else if (d.status === 'claimed') d.status = d.receipts.length ? 'partial' : 'scheduled';
  }
  emit({ type: 'writer_stopped', commitId: approval.commitId, by: approval.by, at: iso(now), noteHash: digest(approval.note) });
}

class Journal {
  #ctx;
  #revision;
  #file;
  #confirmed;
  #owned = false;
  #busy = false;
  #closed = false;

  constructor(ctx, file, { revision, image }) {
    this.#ctx = ctx;
    this.#file = file;
    this.#revision = revision;
    this.#confirmed = { state: image.state, events: image.events };
    const guard = ctx.guard;
    ctx.guard = head => { this.#active(); guard(head); };
  }

  #active() { check(!this.#closed, 'journal session closed, hydrate again'); }
  get head() { this.#active(); return structuredClone(this.#revision.head); }
  read() { this.#active(); return structuredClone(this.#confirmed.state); }
  events() { this.#active(); return structuredClone(this.#confirmed.events); }
  close() { this.#closed = true; }

  async #exclusive(fn) {
    this.#active();
    check(!this.#busy, 'concurrent session operation');
    this.#busy = true;
    try {
      await current(this.#ctx, this.#revision);
      return await fn();
    } catch (error) {
      this.close();
      throw error;
    } finally { this.#busy = false; }
  }

  assertCurrent() {
    return this.#exclusive(() => this.head);
  }

  async #commit(owner, fence, mutate) {
    const old = this.#revision.head;
    const image = local(this.#file, mutate, old.databaseSha256);
    check(image.state.id === old.storeId && image.state.lastClock >= this.#confirmed.state.lastClock &&
      image.state.fence >= this.#confirmed.state.fence, 'journal identity or clock regression');
    for (const [k, d] of Object.entries(this.#confirmed.state.deliveries)) {
      if (d.status !== 'published') continue;
      const current = image.state.deliveries[k];
      check(current?.status === 'published' && digest(current.receipts) === digest(d.receipts),
        'confirmed delivery cannot be removed');
    }
    const revision = await publish(this.#ctx, image, this.#revision, {
      owner, fence, epoch: old.epoch, queueDigest: old.queueDigest,
    });
    this.#active();
    this.#revision = revision;
    this.#confirmed = { state: image.state, events: image.events };
    return image.result;
  }

  acquire(owner, approval) {
    owner = structuredClone(owner);
    approval = structuredClone(approval);
    return this.#exclusive(async () => {
      const old = this.#revision.head;
      checkOwner(owner);
      check(!this.#owned && (!old.owner ? !approval :
        approval?.stopped === true && approval.commitId === old.commitId && owner.nonce !== old.owner.nonce),
      'active writer requires verified stop and exact revision');
      await this.#commit(owner, old.fence + 1, approval ?
        (state, emit) => takeover(state, emit, approval, this.#ctx.clock()) : null);
      this.#owned = true;
      return this.head;
    });
  }

  transaction(fn) {
    return this.#exclusive(async () => {
      check(this.#owned && typeof fn === 'function', 'writer not acquired');
      const { owner, fence } = this.#revision.head;
      return this.#commit(owner, fence, fn);
    });
  }

  release() {
    return this.#exclusive(async () => {
      check(this.#owned, 'only the current writer can release');
      await this.#commit(null, this.#revision.head.fence, null);
      this.#owned = false;
      return this.head;
    });
  }
}

export async function openJournal(options) {
  const ctx = context(options);
  const file = path.join(ctx.dir, 'journal.sqlite');
  return new Journal(ctx, file, await hydrate(ctx, file, options));
}

// Emergency restore is never a fallback for hydrate. The archive's journal
// must be a prefix of the verified current journal. Keep later confirmations,
// unfinished intents and the alert deduplication record, then quarantine again.
export async function restoreJournal(options, preparedDbPath) {
  check(options.stopped === true && uuid.test(options.expected) && hash.test(options.queueDigest),
    'verified stop and exact revision required for restore');
  const ctx = context(options);
  const old = path.join(ctx.dir, '.confirmed-' + randomUUID());
  try {
    const { revision, image: latest } = await hydrate(ctx, old, options);
    const previous = revision.head;
    const archive = local(preparedDbPath);
    const restored = archive.events.at(-1);
    const priorEvents = archive.events.slice(0, -1);
    check(archive.state.paused && archive.state.recoveryHold && archive.state.id !== previous.storeId &&
      restored?.type === 'restored' && restored.snapshot === archive.state.recoveryHold.snapshot &&
      digest(priorEvents) === digest(latest.events.slice(0, priorEvents.length)),
    'quarantined archive and matching journal history required');
    const image = local(preparedDbPath, (state, emit) => {
      const newer = latest.state;
      for (const [k, d] of Object.entries(state.deliveries)) {
        if (d.status === 'published') {
          check(newer.deliveries[k]?.status === 'published' &&
            digest(d.receipts) === digest(newer.deliveries[k].receipts), 'conflicting delivery receipts');
        }
      }
      Object.assign(state.deliveries, newer.deliveries);
      for (const k of ['lastClock', 'fence', 'approvals', 'pauses', 'notices', 'imports', 'telegramAlert']) {
        state[k] = newer[k];
      }
      quarantine(state, { jobs: options.jobs ?? [] });
      for (const event of latest.events.slice(priorEvents.length)) emit(event);
      emit({ type: 'remote_restore', commitId: previous.commitId, at: iso(ctx.clock()) });
    }, sha(archive.bytes));
    return (await publish(ctx, image, revision, {
      owner: null, epoch: previous.epoch + 1, fence: previous.fence + 1, queueDigest: previous.queueDigest,
    })).head;
  } finally { fs.rmSync(old, { force: true }); }
}
