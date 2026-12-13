import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, vi } from 'vitest';
import { loadConfig, materialize } from '../../scripts/social/v2/queue.mjs';
import { mockIO } from '../../scripts/social/v2/adapters/mock.mjs';
import { Store } from '../../scripts/social/v2/state-store.mjs';
import { approve } from '../../scripts/social/v2/operations.mjs';
import { dispatch } from '../../scripts/social/v2/dispatcher.mjs';
import { media } from '../../scripts/social/v2/media.mjs';

export const examples = 'social/v2/examples';
export const fixture = 'social/v2/fixtures/legacy';
export const cfg = loadConfig('social/v2/config.example.json');
export const at = Date.parse('2026-12-20T09:00:00Z');
export const manifest = JSON.parse(fs.readFileSync(examples + '/winter/manifest.json'));
export const cover = media(examples + '/winter', manifest.assets[0]);
export let dir;
let stores;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'social-'));
  stores = [];
  vi.stubGlobal('fetch', vi.fn(() => { throw new Error('network disabled'); }));
});
afterEach(() => {
  for (const store of stores) store.close();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true });
});

export function database(file = 'test.db', backup, reopen = false) {
  const name = path.join(dir, file);
  const store = reopen ? new Store(name) : Store.create(name, backup);
  stores.push(store);
  return store;
}

export function jobs({ adapters = ['telegram'], text = 'Hello! 🌍', image = true, edit = () => {}, config = cfg } = {}) {
  const m = structuredClone(manifest);
  m.targets = m.targets.filter(t => adapters.includes(t.adapter));
  if (!image) {
    m.assets = [];
    for (const t of m.targets) t.assetIds = [];
  }
  edit(m);
  return materialize(config, m, () => text, () => cover);
}

export function harness(list = jobs(), store = database()) {
  const time = { now: at };
  const io = mockIO(cfg, dir);
  const calls = [];
  const respond = io.fetch;
  io.fetch = async (url, init) => {
    const method = new URL(url).pathname.split('/').at(-1);
    calls.push(method);
    return (await io.intercept?.(method, init)) ?? respond(url, init);
  };
  const context = { store, io, clock: () => time.now, rand: () => 0, load: () => list };
  for (const job of list) {
    if (!store.read().approvals[job.contentId]) approve(store, job, 'editor', at);
  }
  return {
    store, io, calls, time, list,
    get: (i = 0) => store.read().deliveries[list[i].key],
    run: options => dispatch({ ...context, ...options }),
  };
}
