import fs from 'node:fs';
import path from 'node:path';
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import { backup, restoreVault, sources, verifyBackup } from '../backup.mjs';
import { alias, check, digest, fields, iso, parse, positive, sha, utc } from '../common.mjs';
import { privatePath } from '../private-files.mjs';
import { Store } from '../state-store.mjs';

const maxBytes = 128 * 1024 * 1024;
const hash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const validTag = value => typeof value === 'string' && value.length && value.length <= 512 && value !== '*';

function derive({ key, environment }, purpose) {
  check(Buffer.isBuffer(key) && key.length === 32, 'invalid payload key');
  return Buffer.from(hkdfSync('sha256', key, 'social-v2/' + alias(environment), purpose, 32));
}

// Verify the exact bytes even when the acknowledgement was lost. Never retry
// the PUT or interpret a conflict as a successful write.
async function writeOnce(storage, name, data, guard) {
  guard?.();
  let put;
  try {
    put = await storage.putIfAbsent(name, data);
    check(validTag(put?.etag), 'missing write version');
  } catch (error) {
    if (error.code !== 'TIMEOUT' || error.status) throw error;
  }
  guard?.();
  const result = await storage.get(name);
  guard?.();
  check(validTag(result.etag) && (!put || put.etag === result.etag) && data.equals(result.data),
    'immutable object verification failed');
  return result;
}

function decrypt(options, name, bytes, expectedHash) {
  check(bytes.length > 28 && bytes.length <= maxBytes + 28, 'invalid payload size');
  const decipher = createDecipheriv('aes-256-gcm', derive(options, 'queue/v1'), bytes.subarray(0, 12));
  decipher.setAAD(Buffer.from(name));
  decipher.setAuthTag(bytes.subarray(-16));
  const plain = Buffer.concat([decipher.update(bytes.subarray(12, -16)), decipher.final()]);
  check(sha(plain) === expectedHash, 'payload checksum mismatch');
  return plain;
}

// Only explicit provisioning may create an absent blob. An existing blob must
// decrypt to the exact expected content, even on a deduplication hit.
async function blob(options, kind, expectedHash, provision) {
  const { storage, environment, guard } = options;
  check(hash(expectedHash), 'invalid payload digest');
  const name = alias(environment) + '/' + kind + '/' + expectedHash;
  guard?.();
  let result;
  try {
    result = await storage.get(name);
  } catch (error) {
    if (!provision || error.status !== 404) throw error;
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', derive(options, 'queue/v1'), iv);
    cipher.setAAD(Buffer.from(name));
    const data = Buffer.concat([iv, cipher.update(provision), cipher.final(), cipher.getAuthTag()]);
    result = await writeOnce(storage, name, data, guard);
  }
  guard?.();
  check(validTag(result.etag) && Buffer.isBuffer(result.data), 'invalid payload response');
  return decrypt(options, name, result.data, expectedHash);
}

const kindOf = name => /\.(png|jpe?g|mp4)$/i.test(name) ? 'media' : 'queue/files';

function inventory({ config, queue }) {
  const { files, revisions } = sources(config, queue);
  const entries = [...files].map(([name, data]) => ({ name, size: data.length, sha256: sha(data) }));
  const manifest = Buffer.from(JSON.stringify({ version: 1, entries, revisions }));
  check(manifest.length <= maxBytes, 'queue manifest exceeds capacity');
  return { entries, files, manifest, queueDigest: sha(manifest) };
}

export async function putQueue(options, paths) {
  const { entries, files, manifest, queueDigest } = inventory(paths);
  for (const { name, sha256 } of entries) await blob(options, kindOf(name), sha256, files.get(name));
  check(inventory(paths).queueDigest === queueDigest, 'queue changed during provisioning');
  await blob(options, 'queue/manifests', queueDigest, manifest);
  return queueDigest;
}

function pathsAt(dir) {
  return { config: path.join(dir, 'config.json'), queue: path.join(dir, 'queue') };
}

export async function getQueue(options, queueDigest) {
  const dir = privatePath(options.dir, true);
  const paths = pathsAt(dir);
  const { entries, version } = parse(await blob(options, 'queue/manifests', queueDigest));
  check(version === 1 && Array.isArray(entries), 'invalid queue manifest');
  fs.mkdirSync(paths.queue, { mode: 0o700 });
  let size = 0;
  for (const entry of entries) {
    fields(entry, ['name', 'size', 'sha256']);
    const { name, sha256 } = entry;
    check((name === 'config.json' || name.startsWith('queue/')) && !/[\0\\:]/.test(name) &&
      name.split('/').every(part => part && part !== '.' && part !== '..') &&
      positive(entry.size) && (size += entry.size) <= maxBytes, 'invalid queue entry');
    const data = await blob(options, kindOf(name), sha256);
    check(data.length === entry.size, 'unexpected queue file size');
    const file = path.join(dir, name);
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(file, data, { mode: 0o600, flag: 'wx' });
  }
  // Re-run the normal schema, media, UTM and approval-digest checks.
  check(inventory(paths).queueDigest === queueDigest, 'queue revision mismatch');
  return paths;
}

function identity({ storeId, epoch, commitId, sequence, queueDigest, codeSha }) {
  const uuid = value => typeof value === 'string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(value);
  check(uuid(storeId) && uuid(commitId) && positive(epoch) && Number.isSafeInteger(sequence) && sequence >= 0 &&
    hash(queueDigest) && /^[a-f0-9]{40}$/.test(codeSha), 'invalid archive origin');
  return { storeId, epoch, commitId, sequence, queueDigest, codeSha };
}

function archiveName(environment, ref) {
  const { storeId, epoch, commitId } = identity(ref);
  check(hash(ref.sha256), 'invalid archive digest');
  return [alias(environment), 'archives', storeId, epoch, commitId, ref.sha256 + '.gdv'].join('/');
}

// The normal P0.1a vault verifies the archive, preserves VK transients and
// retains its device checks. Give it a temporary key bound to this exact origin.
async function withVault(options, ref, action) {
  check(options.storage && options.mirror && options.mirror !== options.storage, 'independent archive store required');
  options.guard?.();
  const temp = fs.mkdtempSync(path.join(privatePath(options.dir, true), '.vault-'));
  try {
    const dir = path.join(temp, 'files');
    const keyFile = path.join(temp, 'key');
    fs.mkdirSync(dir, { mode: 0o700 });
    const key = derive(options, 'archive/v1/' + digest([identity(ref), ref.createdAt]));
    fs.writeFileSync(keyFile, key.toString('hex'), { mode: 0o600, flag: 'wx' });
    return await action({ dir, keyFile, keepDays: 30 });
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

export async function putArchive(options, { config, queue, store, head }) {
  const now = (options.clock ?? Date.now)();
  const ref = { ...identity(head), createdAt: iso(now) };
  return withVault(options, ref, async vault => {
    check(fs.statSync(privatePath(store)).size <= maxBytes, 'database exceeds archive capacity');
    const db = new Store(store, true);
    try {
      const state = db.read();
      check(state.profile === 'mock' && state.id === ref.storeId, 'unexpected archive store');
    } finally { db.close(); }
    const match = () => {
      check(fs.statSync(privatePath(store)).size <= maxBytes &&
        !['-wal', '-shm', '-journal'].some(s => fs.existsSync(store + s)) &&
        sha(fs.readFileSync(store)) === head.databaseSha256 && inventory({ config, queue }).queueDigest === ref.queueDigest,
      'archive inputs differ from confirmed head');
    };
    match();
    const item = await backup({ config, queue, store, backup: vault }, { now });
    match();
    check(item.verified && item.codeSha === ref.codeSha && item.storeId === ref.storeId, 'archive revision mismatch');
    const data = fs.readFileSync(path.join(vault.dir, item.file));
    ref.sha256 = sha(data);
    ref.key = archiveName(options.environment, ref);
    // Compare both read-backs with the exact bytes verified by backup().
    ref.etag = (await writeOnce(options.storage, ref.key, data, options.guard)).etag;
    ref.mirrorEtag = (await writeOnce(options.mirror, ref.key, data, options.guard)).etag;
    return ref;
  });
}

// Explicit disaster recovery reads the independent copy. Never called by hydrate.
export async function getArchive(options, ref) {
  check(ref.key === archiveName(options.environment, ref) && utc(ref.createdAt) <= (options.clock ?? Date.now)(),
    'unexpected archive origin');
  return withVault(options, ref, async ({ dir, keyFile }) => {
    const { data, etag } = await options.mirror.get(ref.key);
    options.guard?.();
    check(validTag(etag) && etag === ref.mirrorEtag && data.length <= maxBytes && sha(data) === ref.sha256,
      'invalid archive copy');
    const file = path.join(dir, 'copy.gdv');
    fs.writeFileSync(file, data, { mode: 0o600, flag: 'wx' });
    const meta = verifyBackup(file, keyFile);
    check(meta.storeId === ref.storeId && meta.createdAt === ref.createdAt && meta.codeSha === ref.codeSha,
      'archive metadata mismatch');
    const output = path.join(options.dir, 'recovered');
    const result = restoreVault(file, keyFile, output, { clock: options.clock });
    const paths = pathsAt(output);
    check(result.paused && result.storeId !== ref.storeId && inventory(paths).queueDigest === ref.queueDigest,
      'unverified recovery');
    options.guard?.();
    return { ...result, ...paths, store: path.join(output, 'journal.sqlite') };
  });
}

// A plan for a separate lifecycle administrator, never a writer delete API.
// Only verified .gdv receipts in this namespace are eligible. Retain at least
// the two latest distinct objects per store and all explicitly protected copies.
export function rotationPlan(archives, { environment, now, keepDays = 30, protectedKeys = [] }) {
  iso(now);
  check(Number.isSafeInteger(keepDays) && keepDays >= 30 && keepDays <= 3650, 'minimum retention is 30 days');
  const seen = new Set(), counts = new Map(), expired = [];
  const prefix = alias(environment) + '/archives/';
  const current = archives.filter(a => a.key.startsWith(prefix)).sort((a, b) => utc(b.createdAt) - utc(a.createdAt));
  for (const ref of current) {
    check(ref.key === archiveName(environment, ref) && validTag(ref.etag) && validTag(ref.mirrorEtag) && utc(ref.createdAt) <= now,
      'invalid archive inventory');
    if (seen.has(ref.key)) continue;
    seen.add(ref.key);
    const count = (counts.get(ref.storeId) ?? 0) + 1;
    counts.set(ref.storeId, count);
    if (count > 2 && !protectedKeys.includes(ref.key) && utc(ref.createdAt) < now - keepDays * 86400000) {
      expired.push(ref.key);
    }
  }
  return expired;
}
