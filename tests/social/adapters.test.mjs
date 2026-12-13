import fs from 'node:fs';
import { expect, test } from 'vitest';
import { media } from '../../scripts/social/v2/media.mjs';
import { materialize } from '../../scripts/social/v2/queue.mjs';
import { reconcile } from '../../scripts/social/v2/operations.mjs';
import { at, cfg, cover, dir, harness, jobs, manifest } from './helpers.mjs';

const vk = () => jobs({ adapters: ['vk'] });
const refusal = error_code => Response.json({ error: { error_code } });

test('T12 VK media persists when wall.post is throttled, then only wall.post is retried', async () => {
  const h = harness(vk());
  h.io.intercept = method => method === 'wall.post' ? refusal(6) : undefined;
  await h.run();
  expect(h.get().receipts.map(r => r.remoteId)).toEqual(['upload-123', 'photo-202_101']);
  h.io.intercept = (method, { body }) => {
    if (method === 'wall.post') expect(body.get('attachments')).toBe('photo-202_101');
  };
  h.time.now += 1000;
  await h.run();
  expect(h.get().status).toBe('published');
  expect(h.get().transient).toBeUndefined();
  expect(h.calls.filter(m => m === 'upload')).toHaveLength(1);
  expect(h.store.events().filter(e => e.type === 'attempt_started').map(e => e.step))
    .toEqual(['upload-0', 'save-0', 'wall.post', 'wall.post']);
});

test('T12 VK ambiguous wall.post does not repeat or discard photo ID', async () => {
  const h = harness(vk());
  h.io.intercept = method => method === 'wall.post' ? refusal(10) : undefined;
  await h.run();
  await h.run();
  expect(h.get().status).toBe('needs_review');
  expect(h.get().receipts[1].remoteId).toBe('photo-202_101');
  expect(h.calls.filter(m => m === 'wall.post')).toHaveLength(1);
});

test.each(['photos.getWallUploadServer', 'photos.saveWallPhoto'])('T12 code 27 at %s switches to messages upload', async method => {
  const h = harness(vk());
  h.io.intercept = name => {
    if (name === method) return refusal(27);
    if (name === 'photos.saveMessagesPhoto') return Response.json({ response: [
      { id: 5, owner_id: -202, access_key: 'test_private_key' },
    ] });
  };
  await h.run();
  expect(h.calls).toContain('photos.getMessagesUploadServer');
  expect(h.calls).toContain('photos.saveMessagesPhoto');
  expect(h.get().status).toBe('published');
  expect(h.calls.filter(m => m === 'wall.post')).toHaveLength(1);
  expect(JSON.stringify(h.store.events())).not.toContain('test_private_key');
});

test('T12 VK read-only retries are bounded, redirects and untrusted uploads rejected', async () => {
  const h = harness(vk());
  let reads = 0;
  h.io.intercept = (method, init) => {
    expect(init.redirect).toBe('error');
    if (method === 'groups.getById' && ++reads < 3) return new Response('', { status: 500 });
    if (method === 'photos.getWallUploadServer') return Response.json({ response: {
      upload_url: 'https://vk.ru.evil.invalid/upload',
    } });
  };
  await h.run();
  expect(h.calls).toEqual(['groups.getById', 'groups.getById', 'groups.getById', 'photos.getWallUploadServer']);
  expect(h.get().status).toBe('blocked');
});

test('T13 Telegram refusal does not stop VK, successful destination never repeats', async () => {
  const h = harness(jobs({ adapters: ['telegram', 'vk'] }));
  h.io.intercept = method => method === 'sendPhoto' ? Response.json({ ok: false, error_code: 403 }) : undefined;
  const report = await h.run();
  expect(report.content['winter-demo']).toBe('partial');
  expect(report.rows.map(row => row.status)).toEqual(['blocked', 'published']);
  await h.run();
  expect(h.calls.filter(m => m === 'wall.post')).toHaveLength(1);
});

test('T16 offline package contains media, time and UTM, requires manual confirmation', async () => {
  const h = harness(jobs({ adapters: ['manual'] }));
  const report = await h.run();
  await h.run();
  expect(report.counts).toMatchObject({ published: 0, partial: 0, manual_ready: 1 });
  const root = dir + '/' + h.get().receipts[0].remoteId;
  const target = JSON.parse(fs.readFileSync(root + '/target.json'));
  expect(target.scheduledAt).toBe(manifest.targets[2].scheduledAt);
  expect(fs.readFileSync(root + '/post.txt', 'utf8')).toContain(target.link);
  expect(fs.readFileSync(root + '/README.txt', 'utf8')).toContain('confirm-manual');
  expect(fs.readFileSync(root + '/' + target.media[0])).toEqual(cover.data);
  const url = new URL(target.link);
  expect(url.hash).toBe('#cafe');
  expect(Object.fromEntries(url.searchParams)).toEqual({
    demo: '1', utm_source: 'demo', utm_medium: 'organic_social', utm_campaign: 'winter',
    utm_content: 'winter-demo-manual-ru',
  });
  const confirmation = { actor: 'operator', action: 'manual', note: 'verified ID' };
  expect(() => reconcile(h.store, h.list[0], confirmation, at)).toThrow();
  reconcile(h.store, h.list[0], { ...confirmation, remoteId: 'test-8' }, at);
  expect((await h.run()).counts.published).toBe(1);
  expect(h.calls).toHaveLength(0);
  expect(fetch).not.toHaveBeenCalled();
});

test('T17 RU/EN graphemes, thread and multiple text steps preserve plain text', async () => {
  const mark = '👩🏽‍💻';
  const text = 'я'.repeat(4095) + mark + 'Россия & English <plain> *x* '.repeat(220);
  const h = harness(jobs({ text }));
  const parts = [];
  h.io.intercept = (method, { body }) => {
    if (method === 'sendMessage') parts.push(JSON.parse(body));
  };
  await h.run();
  expect(parts.every(p => !p.parse_mode && p.message_thread_id === 12 && p.text.length <= 4096)).toBe(true);
  expect(parts[1].text.startsWith(mark)).toBe(true);
  expect(parts.map(p => p.text).join('')).toBe(h.list[0].text);
  expect(h.get().status).toBe('published');
});

test('T17 Telegram album and one MP4, check duration, reject mixed album and VK video', async () => {
  const m = structuredClone(manifest);
  m.targets = [m.targets[0]];
  const clip = media('social/v2/fixtures', { id: 'clip', type: 'video/mp4', path: 'demo.mp4' });
  expect(clip.duration).toBe(1);
  const build = () => materialize(cfg, m, () => 'Видео', a => a.id === 'clip' ? clip : { ...cover, ...a });
  m.assets.push({ ...m.assets[0], id: 'other' });
  m.targets[0].assetIds.push('other');
  const h = harness(build());
  await h.run();
  expect(h.calls).toEqual(['sendMediaGroup']);
  expect(h.get().receipts[0].remoteId).toHaveLength(2);
  m.assets[1] = { id: 'clip', type: 'video/mp4', path: 'demo.mp4' };
  m.targets[0].assetIds[1] = 'clip';
  expect(build).toThrow();
  m.targets[0].assetIds = ['clip'];
  m.contentId = 'video';
  const h2 = harness(build(), h.store);
  await h2.run({ clock: () => at + 7200000 });
  expect(h2.calls).toEqual(['sendVideo']);
  m.targets = [{ ...manifest.targets[1], assetIds: ['clip'] }];
  expect(build).toThrow();
});
