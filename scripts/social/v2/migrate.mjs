import fs from 'node:fs';
import path from 'node:path';
import { alias, check, digest, fields, fromLocal, iso, parse, positive, unique, utc } from './common.mjs';
import { inside, media, readText } from './media.mjs';
import { materialize } from './queue.mjs';
import { configSchema } from './schema.mjs';
import { tick } from './operations.mjs';

const zone = 'Europe/Moscow';
const channels = { tg: 'telegram', vk: 'vk' };
const target = ch => 'legacy-' + channels[ch];
const content = id => alias('legacy-' + alias(id));

function legacyConfig(old) {
  fields(old, ['telegram', 'vk']);
  fields(old.telegram, ['chat', 'threads'], ['testThread']);
  fields(old.vk, ['group']);
  const { chat, threads, testThread } = old.telegram;
  if (testThread) check(Object.hasOwn(threads, testThread), 'unknown legacy test thread');
  // Private conversion only. Disable both switches even for mock execution.
  return configSchema({
    schemaVersion: 2, mode: 'test', notifications: false,
    retry: { attempts: 3, baseMs: 1000, maxMs: 60000, timeoutMs: 15000 },
    limits: { perDay: 2, perRun: 1, intervalMinutes: 120 },
    targets: {
      [target('tg')]: { adapter: 'telegram', account: 'legacy-tg', enabled: false, timezone: zone, chat, threads },
      [target('vk')]: { adapter: 'vk', account: 'legacy-vk', enabled: false, timezone: zone, group: old.vk.group },
    },
  });
}

function legacyPost(raw) {
  const match = raw.replace(/\r/g, '').match(/^---\n([\s\S]+?)\n---\n([\s\S]*)$/);
  check(match, 'legacy header missing');
  const meta = {};
  for (const line of match[1].split('\n')) {
    const field = /^(date|time|channels|images|thread):\s*(.+)$/.exec(line);
    check(field && !Object.hasOwn(meta, field[1]), 'invalid legacy header');
    meta[field[1]] = field[2].trim();
  }
  const texts = {};
  let cur;
  for (const line of match[2].split('\n')) {
    const heading = /^##\s*(tg|vk)\s*$/i.exec(line);
    if (heading) {
      cur = heading[1].toLowerCase();
      check(!texts[cur], 'duplicate legacy heading');
      texts[cur] = [];
    } else {
      check(!line.startsWith('##') && (cur || !line.trim()), 'unknown legacy channel');
      if (cur) texts[cur].push(line);
    }
  }
  const split = value => unique(value.split(',').map(s => s.trim()));
  const selected = meta.channels ? split(meta.channels) : Object.keys(texts);
  check(selected.length && selected.every(ch => Object.hasOwn(channels, ch) && texts[ch]?.join('\n').trim()),
    'missing legacy channel or text');
  const start = fromLocal(meta.date + 'T' + (meta.time ?? '10:12') + ':00', zone);
  return { selected, start, texts, thread: meta.thread ?? 'default', images: meta.images ? split(meta.images) : [] };
}

function confirmations(published) {
  check(published && Object.getPrototypeOf(published) === Object.prototype, 'invalid legacy journal');
  const receipts = new Map();
  for (const [id, entries] of Object.entries(published)) {
    content(id);
    fields(entries, [], ['tg', 'vk']);
    check(Object.keys(entries).length, 'empty legacy confirmation');
    for (const [ch, receipt] of Object.entries(entries)) {
      fields(receipt, ['at', 'result']);
      const { at, result } = receipt;
      utc(at);
      check(ch === 'tg' ? Array.isArray(result) && result.length && result.every(positive) :
        typeof result === 'string' && /^https:\/\/vk\.(ru|com)\/wall-\d+_\d+$/.test(result), 'invalid legacy receipt');
      receipts.set(id + '/' + ch, { id: 'legacy', at, remoteId: result });
    }
  }
  return receipts;
}

// No state or filesystem writes. mapping = { currentBasename: confirmedHistoricalBasename }.
export function snapshot(root, now, { commit = 'fixture', mapping = {} } = {}) {
  check(commit === 'fixture' || /^[0-9a-f]{40}$/.test(commit), 'invalid commit SHA');
  const configText = readText(root, 'config.json');
  const config = legacyConfig(parse(configText));
  const journal = readText(root, 'published.json');
  const facts = confirmations(parse(journal));
  const queue = inside(root, 'queue');
  const ids = fs.readdirSync(queue).filter(f => f.endsWith('.md') && !f.startsWith('_')).sort().map(f => f.slice(0, -3));
  check(mapping && Object.getPrototypeOf(mapping) === Object.prototype && Object.entries(mapping).every(
    ([key, id]) => ids.includes(key) && !ids.includes(id) && [...facts.keys()].some(k => k.startsWith(alias(id) + '/'))),
  'invalid rename mapping');
  const originals = unique(ids.map(id => mapping[alias(id)] ?? id));
  const materials = [], rows = [], hashes = [], revisions = [], fingerprints = new Set();
  const orphan = [...facts.keys()].filter(key => !originals.includes(key.split('/')[0]));
  const record = (legacyId, id, ch, status, receipt, fingerprint) => {
    rows.push({ legacyId, contentId: content(id), targetId: target(ch), status, receipt, fingerprint });
  };
  for (const [index, filename] of ids.entries()) {
    const id = originals[index];
    const raw = readText(queue, filename + '.md');
    const p = legacyPost(raw);
    const files = new Map();
    const assets = p.images.map((name, i) => {
      check(!name.includes('/'), 'legacy image must be a basename');
      const type = /\.png$/i.test(name) ? 'image/png' : 'image/jpeg';
      const a = media(inside(root, 'img'), { id: 'image-' + i, path: name, type });
      const file = 'media/' + a.id + path.extname(name);
      files.set(file, a.data);
      return { ...a, path: file };
    });
    hashes.push([filename, raw, assets.map(a => a.hash)]);
    const m = {
      schemaVersion: 2, contentId: content(id), revision: 1, campaignId: 'legacy', language: 'ru',
      status: 'draft', source: { type: 'legacy', ref: id },
      assets: assets.map(({ id, path, type }) => ({ id, path, type })),
      targets: p.selected.map(ch => {
        files.set(ch + '.md', p.texts[ch].join('\n').trim());
        return {
          targetId: target(ch), adapter: channels[ch], timezone: zone,
          scheduledAt: iso(p.start), expiresAt: iso(p.start + 86400000),
          textFile: ch + '.md', assetIds: assets.map(a => a.id),
          ...(ch === 'tg' ? { thread: p.thread } : {}),
        };
      }),
    };
    const jobs = materialize(config, m, f => files.get(f), a => assets.find(x => x.id === a.id));
    revisions.push(...jobs.map(j => [j.key, j.digest]));
    for (const ch of Object.keys(channels)) {
      const receipt = facts.get(id + '/' + ch);
      const job = jobs.find(j => j.targetId === target(ch));
      check(!receipt || job, 'legacy journal channel mismatch');
      if (!job) continue;
      const fingerprint = digest([ch, job.text, assets.map(a => a.hash)]);
      check(!fingerprints.has(fingerprint), 'duplicate legacy content');
      fingerprints.add(fingerprint);
      const review = p.start <= now || orphan.some(k => k.endsWith('/' + ch)) ||
        p.selected.some(other => facts.has(id + '/' + other));
      record(filename, id, ch, receipt ? 'published' : review ? 'needs_review' : 'draft', receipt, fingerprint);
    }
    materials.push({ manifest: m, files });
  }
  // Keep all unmatched facts. Never infer an identity from a similar date or title.
  for (const key of orphan) {
    const [id, ch] = key.split('/');
    record(id, id, ch, 'published', facts.get(key));
  }
  const inventory = rows.map(({ legacyId, contentId, targetId, status }) => ({ legacyId, contentId, targetId, status }));
  const hash = digest([commit, configText, journal, hashes, mapping, inventory]);
  return { config, materials, rows, revisions, report: { commit, hash, files: ids.length, unmatched: orphan.length, inventory } };
}

export function applySnapshot(store, data, output, hash, now) {
  check(hash === data.report.hash, 'migration confirmation required');
  return store.transaction((state, emit) => {
    if (state.imports[hash]) return 'already_imported';
    tick(state, now);
    check(!fs.existsSync(output), 'choose a new private directory');
    for (const row of data.rows) {
      const key = row.contentId + '/' + row.targetId;
      const d = state.deliveries[key];
      check(!d || (d.legacy && !d.pending && !d.lease && (!d.fingerprint || d.fingerprint === row.fingerprint) &&
        (d.status !== 'published' || digest(d.receipts[0]) === digest(row.receipt ?? null))), 'import conflicts with store');
      check(!row.fingerprint || !Object.entries(state.deliveries).some(([k, v]) =>
        k !== key && row.fingerprint === v.fingerprint), 'legacy ID changed');
      if (d?.status === 'published') continue;
      check(!d?.cancelled && !d?.receipts.length && (!d || ['scheduled', 'needs_review'].includes(d.status)),
        'review local changes before delta');
      const review = !row.receipt && (row.status === 'needs_review' || d?.status === 'needs_review');
      state.deliveries[key] = {
        legacy: true, fingerprint: row.fingerprint, account: data.config.targets[row.targetId].account,
        status: row.receipt ? 'published' : review ? 'needs_review' : 'scheduled',
        reason: review ? 'legacy_review' : undefined,
        receipts: row.receipt ? [row.receipt] : [],
        ...(row.receipt ? { publicAt: utc(row.receipt.at) } : {}),
      };
      emit({ type: 'import', key, status: row.status, at: iso(now), hash, receipt: row.receipt });
    }
    const dir = fs.mkdtempSync(path.resolve(output) + '.staging-');
    const write = (file, bytes) => fs.writeFileSync(path.join(dir, file), bytes, { flag: 'wx', mode: 0o600, flush: true });
    write('config.json', JSON.stringify(data.config, null, 2));
    fs.mkdirSync(path.join(dir, 'queue'));
    for (const { manifest, files } of data.materials) {
      const prefix = 'queue/' + manifest.contentId + '/';
      fs.mkdirSync(path.join(dir, prefix, 'media'), { recursive: true });
      write(prefix + 'manifest.json', JSON.stringify(manifest, null, 2));
      for (const [file, bytes] of files) write(prefix + file, bytes);
    }
    fs.renameSync(dir, output);
    state.imports[hash] = iso(now);
    return 'imported';
  });
}
