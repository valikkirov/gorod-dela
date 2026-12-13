import fs from 'node:fs';
import { check, digest, parse, unique, utc } from './common.mjs';
import { inside, media, readText } from './media.mjs';
import { configSchema, manifestSchema } from './schema.mjs';
import { taggedLink } from './attribution.mjs';
import { adapters } from './adapters/index.mjs';

export function loadConfig(file) {
  return configSchema(parse(fs.readFileSync(file, 'utf8')));
}

// Inputs can come from a real directory or the in-memory staging area of a migration.
export function materialize(config, m, read, loadAsset) {
  manifestSchema(m, config);
  const assets = new Map(m.assets.map(a => [a.id, loadAsset(a)]));
  const targets = m.targets.map(t => {
    const dest = config.targets[t.targetId];
    const link = taggedLink(m.link, m.contentId, m.campaignId, t.targetId, dest.source ?? dest.adapter);
    const raw = read(t.textFile);
    check(raw.trim() && raw.isWellFormed() && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(raw),
      'empty or invalid plain text');
    const text = raw.trim() + (link ? '\n\n' + link : '');
    const job = {
      ...t, contentId: m.contentId, revision: m.revision, status: m.status, sourceType: m.source.type,
      key: m.contentId + '/' + t.targetId, account: dest.account, dest, text, raw, link,
      start: utc(t.scheduledAt), end: utc(t.expiresAt),
      assets: t.assetIds.map(id => assets.get(id)), limits: dest.limits ?? config.limits,
      retry: config.retry,
    };
    const adapter = adapters[t.adapter];
    adapter.validate(job);
    return { ...job, steps: adapter.buildPlan(job) };
  });
  // Every target shares one approval. Changing even another target invalidates it.
  const hash = digest({
    manifest: m, mode: config.mode, retry: config.retry,
    assets: [...assets.values()].map(a => a.hash),
    targets: targets.map(({ raw, text, dest, limits, steps }) => ({ raw, text, dest, limits, steps })),
  });
  return targets.map(job => ({ ...job, digest: hash }));
}

export function loadQueue(config, root) {
  configSchema(config);
  const ids = [];
  const jobs = [];
  check(!fs.lstatSync(root).isSymbolicLink(), 'symlink root');
  // One directory per material. Its name and the manifest filename are not delivery keys.
  for (const name of fs.readdirSync(root).sort()) {
    const dir = inside(root, name);
    check(fs.statSync(dir).isDirectory(), 'expected queue directory');
    const files = fs.readdirSync(dir).filter(f => f.endsWith('.json'));
    check(files.length === 1, 'expected exactly one manifest');
    const manifest = parse(readText(dir, files[0]));
    jobs.push(...materialize(config, manifest, file => readText(dir, file), a => media(dir, a)));
    ids.push(manifest.contentId);
  }
  unique(ids);
  return jobs;
}
