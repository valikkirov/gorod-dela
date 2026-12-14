import fs from 'node:fs';
import path from 'node:path';
import { backup as sqliteBackup } from 'node:sqlite';
import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { check, digest, iso, parse, sha, utc } from './common.mjs';
import { privatePath, privateText } from './private-files.mjs';
import { bytes, inside, readText } from './media.mjs';
import { loadConfig, loadQueue } from './queue.mjs';
import { Store, quarantine } from './state-store.mjs';

const maxBytes = 128 * 1024 * 1024;
const day = 86400000;
const magic = Buffer.from('GDV2B01\n');

function syncDir(dir) {
  const fd = fs.openSync(dir, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY);
  try {
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

function keyBytes(keyFile, dir) {
  check(!privatePath(keyFile).startsWith(path.resolve(dir) + path.sep), 'keep backup key separately');
  const hex = privateText(keyFile);
  check(/^[0-9a-f]{64}$/i.test(hex), 'expected a 256-bit backup key');
  return Buffer.from(hex, 'hex');
}

function codeRevision() {
  const root = fileURLToPath(new URL('../../../', import.meta.url));
  const revision = execFileSync('git', ['-C', root, 'rev-parse', 'HEAD'],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  check(/^[0-9a-f]{40}$/.test(revision), 'code revision missing');
  return revision;
}

// Only the validated config, manifests and their actual inputs. Never walk the
// credentials directory, include permits, or archive unrelated files.
export function sources(config, queue) {
  const files = new Map([['config.json', fs.readFileSync(config)]]);
  const cfg = loadConfig(config);
  const jobs = loadQueue(cfg, queue);
  for (const name of fs.readdirSync(queue).sort()) {
    const root = inside(queue, name);
    const file = fs.readdirSync(root).find(f => f.endsWith('.json'));
    const m = parse(readText(root, file));
    const add = (relative, max) => files.set('queue/' + name + '/' + relative, bytes(root, relative, max));
    add(file);
    for (const target of m.targets) add(target.textFile);
    for (const a of m.assets) add(a.path, 50000000);
  }
  check([...files.values()].reduce((s, b) => s + b.length, 0) <= maxBytes, 'snapshot exceeds capacity');
  return { files, revisions: jobs.map(j => [j.key, j.digest]) };
}

function index(files) {
  return [...files].map(([name, data]) => ({ name, size: data.length, sha256: sha(data) }));
}

function encrypt(files, metadata, key) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(magic);
  const manifest = Buffer.from(JSON.stringify({ ...metadata, entries: index(files) }));
  const size = Buffer.alloc(4);
  size.writeUInt32BE(manifest.length);
  const chunks = [magic, iv, cipher.update(size), cipher.update(manifest)];
  for (const data of files.values()) chunks.push(cipher.update(data));
  chunks.push(cipher.final(), cipher.getAuthTag());
  check(chunks.reduce((sum, b) => sum + b.length, 0) <= maxBytes, 'snapshot exceeds capacity');
  return Buffer.concat(chunks);
}

function decode(file, keyFile) {
  const key = keyBytes(keyFile, path.dirname(file));
  check(fs.statSync(privatePath(file)).size <= maxBytes, 'invalid archive size');
  const b = fs.readFileSync(file);
  check(b.subarray(0, 8).equals(magic), 'invalid archive');
  const decipher = createDecipheriv('aes-256-gcm', key, b.subarray(8, 20));
  decipher.setAAD(magic);
  decipher.setAuthTag(b.subarray(-16));
  const plain = Buffer.concat([decipher.update(b.subarray(20, -16)), decipher.final()]);
  let offset = 4 + plain.readUInt32BE();
  const m = parse(plain.subarray(4, offset).toString('utf8'));
  check(m.version === 1 && m.schemaVersion === 2 && /^[0-9a-f]{40}$/.test(m.codeSha) &&
    Array.isArray(m.entries), 'unsupported snapshot manifest');
  utc(m.createdAt);
  const files = new Map();
  for (const { name, size, sha256 } of m.entries) {
    check((name === 'journal.sqlite' || name === 'config.json' || name.startsWith('queue/')) &&
      !/[\0\\:]/.test(name) && name.split('/').every(p => p && p !== '.' && p !== '..') &&
      !files.has(name) && Number.isSafeInteger(size) && size > 0, 'invalid archive entry');
    const data = plain.subarray(offset, offset + size);
    check(data.length === size && sha(data) === sha256, 'snapshot checksum mismatch');
    files.set(name, data);
    offset += size;
  }
  check(offset === plain.length && files.has('journal.sqlite') && files.has('config.json'), 'incomplete snapshot');
  return { metadata: m, files };
}

export function verifyBackup(file, keyFile) {
  const { metadata: m, files } = decode(file, keyFile);
  return { verified: true, snapshot: m.snapshot, createdAt: m.createdAt, codeSha: m.codeSha,
    storeId: m.storeId, events: m.events, files: files.size };
}

async function capture(cfg, now, key) {
  const { store, config, queue } = cfg;
  const dir = fs.mkdtempSync(path.join(path.dirname(store), '.snapshot-'));
  const temp = path.join(dir, 'journal.sqlite');
  const source = new Store(store);
  try {
    // Exclude DB writers while native SQLite online backup uses a separate reader.
    source.db.exec('BEGIN IMMEDIATE');
    const values = sources(config, queue);
    const reader = new Store(store, true);
    try {
      await sqliteBackup(reader.db, temp);
    } finally {
      reader.close();
    }
    const after = sources(config, queue);
    check(digest(index(values.files)) === digest(index(after.files)) &&
      digest(values.revisions) === digest(after.revisions), 'queue changed during backup');
    const state = source.read();
    const metadata = { version: 1, schemaVersion: state.version, snapshot: randomUUID(), storeId: state.id,
      createdAt: iso(now), codeSha: codeRevision(), events: source.events().length, revisions: values.revisions };
    check(fs.statSync(temp).size <= maxBytes, 'database exceeds snapshot capacity');
    values.files.set('journal.sqlite', fs.readFileSync(temp));
    return encrypt(values.files, metadata, key);
  } finally {
    source.close(); // releases the write reservation without committing anything
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

export async function backup(cfg, { now = Date.now(), intervalMs = 0 } = {}) {
  const { dir, keyFile, keepDays } = cfg.backup;
  const root = privatePath(dir, true);
  const key = keyBytes(keyFile, root);
  const database = new Store(privatePath(cfg.store), true);
  let state;
  try { state = database.read(); } finally { database.close(); }
  check(state.id && /^[a-f0-9-]{36}$/.test(state.id), 'restore P0 export to initialize backup ID');
  check(Number.isInteger(keepDays) && keepDays >= 30 && keepDays <= 3650, 'minimum retention is 30 days');
  if (state.profile === 'staging') {
    check(fs.statSync(root).dev !== fs.statSync(cfg.store).dev, 'independent backup volume required');
  }
  const prefix = 'social-v2-' + state.id + '-';
  const previous = fs.readdirSync(root).filter(name =>
    name.startsWith(prefix) && /^\d{13}-[a-f0-9-]{36}\.gdv$/.test(name.slice(prefix.length))).sort().reverse();
  if (previous.length) {
    const last = verifyBackup(path.join(root, previous[0]), keyFile);
    check(last.storeId === state.id && utc(last.createdAt) <= now, 'backup identity or timestamp mismatch');
    if (now - utc(last.createdAt) < intervalMs) return { result: 'current', createdAt: last.createdAt };
  }
  const file = prefix + String(now).padStart(13, '0') + '-' + randomUUID() + '.gdv';
  const temp = path.join(root, '.' + file + '.part');
  const dest = path.join(root, file);
  fs.writeFileSync(temp, await capture(cfg, now, key), { flag: 'wx', mode: 0o600, flush: true });
  const result = verifyBackup(temp, keyFile);
  check(result.storeId === state.id && result.createdAt === iso(now), 'snapshot verification failed');
  fs.linkSync(temp, dest);
  fs.unlinkSync(temp);
  syncDir(root);
  for (const name of previous.slice(1)) {
    if (Number(name.slice(prefix.length, prefix.length + 13)) >= now - keepDays * day) continue;
    const old = path.join(root, name);
    const meta = verifyBackup(old, keyFile);
    check(meta.storeId === state.id && utc(meta.createdAt) < now - keepDays * day, 'unexpected old backup');
    fs.unlinkSync(old);
  }
  syncDir(root);
  return { result: 'saved', file, ...result };
}

export function restoreVault(file, keyFile, output, { clock = Date.now } = {}) {
  const started = performance.now();
  const { metadata, files } = decode(file, keyFile);
  const parent = privatePath(path.dirname(output), true);
  check(!fs.existsSync(output), 'restore requires a new directory');
  const tmp = fs.mkdtempSync(path.join(parent, '.restore-'));
  try {
    fs.mkdirSync(path.join(tmp, 'queue'), { mode: 0o700 });
    for (const [name, data] of files) {
      const file = path.join(tmp, name);
      fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
      fs.writeFileSync(file, data, { mode: 0o600, flag: 'wx', flush: true });
    }
    const jobs = loadQueue(loadConfig(path.join(tmp, 'config.json')), path.join(tmp, 'queue'));
    check(digest(jobs.map(j => [j.key, j.digest])) === digest(metadata.revisions), 'restored revision mismatch');
    const db = new Store(path.join(tmp, 'journal.sqlite'));
    let result;
    try {
      check(db.events().length === metadata.events, 'journal count mismatch');
      result = db.transaction((state, emit) => {
        check(state.id === metadata.storeId, 'store identity mismatch');
        quarantine(state, { jobs });
        state.id = randomUUID();
        state.recoveryHold = { snapshot: metadata.snapshot, from: metadata.createdAt, restoredAt: iso(clock()) };
        emit({ type: 'restored', ...state.recoveryHold });
        return { storeId: state.id, ...state.recoveryHold, paused: true };
      });
    } finally {
      db.close();
    }
    fs.renameSync(tmp, output);
    syncDir(parent);
    return { ...result, codeSha: metadata.codeSha, files: files.size, elapsedMs: Math.ceil(performance.now() - started) };
  } catch (error) {
    fs.rmSync(tmp, { recursive: true, force: true });
    throw error;
  }
}
