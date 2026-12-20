// v1 MVP: existing Markdown queue and Telegram/VK adapters, durable Git intent.
// No dependencies. Node 22+. See social/README.md for activation and reconciliation.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { GitJournal, seedLegacy, keyOf, validId, validResult } from './journal.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const today = () => new Date(Date.now() + 3 * 3600e3).toISOString().slice(0, 10);
const die = message => { throw new Error(message); };
const hash = value => createHash('sha256').update(value).digest('hex');
const list = value => value ? value.split(',').map(x => x.trim()).filter(Boolean) : [];
const channels = ['tg', 'vk'];
const goodDate = value => /^\d{4}-\d{2}-\d{2}$/.test(value ?? '') &&
  Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;

export function loadQueue(root, legacy) {
  const dir = path.join(root, 'social', 'queue');
  const reserved = new Set(Object.keys(legacy));
  const seen = new Set(reserved);
  const posts = [];
  for (const name of fs.readdirSync(dir).filter(n => n.endsWith('.md') && !n.startsWith('_')).sort()) {
    // The previously delivered files are frozen; don't reinterpret even if their content has changed.
    if (reserved.has(path.basename(name, '.md'))) continue;
    const file = path.join(dir, name);
    if (!fs.lstatSync(file).isFile()) die('Очередь: не обычный файл: ' + name);
    const raw = fs.readFileSync(file, 'utf8').replace(/\r/g, '');
    const match = raw.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
    if (!match) die('Нет шапки: ' + name);
    const meta = Object.create(null);
    for (const line of match[1].split('\n')) {
      const m = line.match(/^([a-z]+):\s*(.*?)\s*$/);
      if (!m || !['id','date','channels','images','thread','approved'].includes(m[1]) || m[1] in meta)
        die('Неизвестное/повторное поле: ' + name);
      meta[m[1]] = m[2];
    }
    const id = meta.id;
    if (!validId(id) || seen.has(id)) die('Нужен уникальный неизменяемый id: ' + name);
    seen.add(id);
    if (!goodDate(meta.date)) die('Недопустимая дата: ' + id);
    if (!['true','false',undefined].includes(meta.approved)) die('Некорректное поле approved: ' + id);
    const texts = Object.create(null);
    let current;
    for (const line of match[2].split('\n')) {
      const h = line.match(/^##\s*(tg|vk)\s*$/i);
      if (h) {
        current = h[1].toLowerCase();
        if (current in texts) die('Повторный раздел текста: ' + id);
        texts[current] = [];
      } else if (current) texts[current].push(line);
    }
    for (const ch of Object.keys(texts)) texts[ch] = texts[ch].join('\n').trim();
    const targets = meta.channels ? list(meta.channels) : Object.keys(texts);
    if (!targets.length || new Set(targets).size !== targets.length ||
        targets.some(ch => !channels.includes(ch) || !texts[ch]))
      die('Нет корректного текста/канала: ' + id);
    const images = list(meta.images);
    // MVP deliberately uses at most one image + caption — no multi-request Telegram posts.
    if (meta.approved === 'true' && (images.length > 1 ||
        images.some(n => !/^[a-zA-Z0-9_-]+\.(?:jpe?g|png)$/i.test(n))))
      die('MVP: только одно JPG/PNG: ' + id);
    const p = { id, date: meta.date, approved: meta.approved === 'true', targets, images,
      thread: meta.thread || 'default', texts };
    posts.push(p);
  }
  return posts;
}

function prepare(root, p, ch, config) {
  const text = p.texts[ch];
  if (!text || text.length > (ch === 'tg' && p.images.length ? 1024 : 4096))
    die('Текст превышает лимит MVP: ' + keyOf(p.id, ch));
  let media = null;
  if (p.images.length) {
    const name = p.images[0], file = path.join(root, 'social', 'img', name);
    if (!fs.existsSync(file) || !fs.lstatSync(file).isFile() || fs.statSync(file).size > 5 * 1024 * 1024)
      die('Нет изображения или файл превышает 5 МиБ: ' + p.id);
    const bytes = fs.readFileSync(file);
    if (!bytes.length) die('Пустое изображение: ' + p.id);
    media = { name, bytes, type: /\.png$/i.test(name) ? 'image/png' : 'image/jpeg' };
  }
  let destination;
  if (ch === 'tg') {
    if (!Number.isSafeInteger(config.telegram?.chat) || config.telegram.chat === 0)
      die('Некорректная настройка Telegram');
    const thread = config.telegram.threads?.[p.thread];
    if (!Number.isSafeInteger(thread) || thread <= 0) die('Неизвестная тема Telegram: ' + p.thread);
    destination = { chat: config.telegram.chat, thread };
  } else {
    if (typeof config.vk?.group !== 'string' || !/^[a-zA-Z0-9_.]+$/.test(config.vk.group))
      die('Некорректная настройка VK');
    destination = { group: config.vk.group };
  }
  const digest = hash(JSON.stringify({ id: p.id, ch, date: p.date, text, destination,
    media: media ? { name: media.name, sha256: hash(media.bytes) } : null }));
  return { id: p.id, ch, text, destination, media, digest };
}

// Only successful, validated API responses are confirmations. Never retry a write.
export function createSender({ tgToken, vkToken, fetchImpl = globalThis.fetch }) {
  async function json(url, options) {
    let res, body;
    try {
      res = await fetchImpl(url, { ...options, redirect: 'error', signal: AbortSignal.timeout(30_000) });
      body = await res.json();
    } catch { die('Ответ платформы не подтверждён'); }
    if (!res.ok || !body || typeof body !== 'object') die('Ответ платформы не подтверждён');
    return body;
  }
  async function tg(method, body) {
    const r = await json('https://api.telegram.org/bot' + tgToken + '/' + method, {
      method: 'POST', ...(body instanceof FormData ? { body } :
        { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    });
    if (r.ok !== true || !r.result) die('Telegram: отказ либо неизвестный результат');
    return r.result;
  }
  async function vk(method, params) {
    const r = await json('https://api.vk.ru/method/' + method, { method: 'POST',
      body: new URLSearchParams({ ...params, access_token: vkToken, v: '5.199' }) });
    if (r.error) {
      const e = new Error('VK: отказ ' + method);
      e.vkCode = r.error.error_code;
      throw e;
    }
    if (!r.response) die('VK: неизвестный результат ' + method);
    return r.response;
  }
  async function upload(url, m) {
    let parsed;
    try { parsed = new URL(url); } catch { die('VK: некорректный адрес загрузки'); }
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password)
      die('VK: небезопасный адрес загрузки');
    const fd = new FormData();
    fd.set('photo', new Blob([m.bytes], { type: m.type }), m.name);
    return json(parsed.href, { method: 'POST', body: fd });
  }
  function attachment(ph) {
    if (!Number.isSafeInteger(ph?.owner_id) || ph.owner_id === 0 || !Number.isSafeInteger(ph?.id) || ph.id <= 0)
      die('VK: нет ID изображения');
    if (ph.access_key && !/^[a-zA-Z0-9_-]+$/.test(ph.access_key)) die('VK: неверное вложение');
    return { value: 'photo' + ph.owner_id + '_' + ph.id + (ph.access_key ? '_' + ph.access_key : ''),
      ownerId: ph.owner_id, id: ph.id };
  }
  async function vkPhoto(g, media) {
    // Preserve v1's explicit code-27 fallback, only for the upload-server lookup.
    // After any ambiguous upload/save result, stop rather than retry.
    let up;
    try { up = await vk('photos.getWallUploadServer', { group_id: String(g.id) }); }
    catch (e) {
      if (e.vkCode !== 27) throw e;
      const backup = await vk('photos.getMessagesUploadServer', { peer_id: '0' });
      const sent = await upload(backup.upload_url, media);
      const [ph] = await vk('photos.saveMessagesPhoto', { photo: sent.photo, server: String(sent.server), hash: sent.hash });
      return attachment(ph);
    }
    const sent = await upload(up.upload_url, media);
    const [ph] = await vk('photos.saveWallPhoto', { group_id: String(g.id), photo: sent.photo, server: String(sent.server), hash: sent.hash });
    return attachment(ph);
  }
  function requireToken(ch) {
    if (!(ch === 'tg' ? tgToken : vkToken)) die('Нет ключа для ' + ch);
  }
  async function verifyVkPhotoPost(groupId, postId, text, photo) {
    const link = 'https://vk.ru/wall-' + groupId + '_' + postId;
    // wall.post only confirms the ID. Read the stored post, not the upload response.
    // Exactly one read; any mismatch/failure leaves the durable intent unresolved.
    const stop = reason => die('STOP: VK ' + reason + '; запись ' + link +
      ' — нужна ручная сверка, повторная публикация запрещена');
    let response;
    try {
      response = await vk('wall.getById', { posts: '-' + groupId + '_' + postId, extended: '0' });
    } catch (e) {
      stop('не удалось прочитать запись' +
        (Number.isSafeInteger(e?.vkCode) ? ' (код ' + e.vkCode + ')' : ''));
    }
    // API 5.199 returns items; accept a legacy array only with the same strict checks.
    const posts = Array.isArray(response) ? response : response?.items;
    if (!Array.isArray(posts) || posts.length !== 1 || posts[0]?.owner_id !== -groupId ||
        posts[0]?.id !== postId || posts[0].is_deleted || posts[0].deleted)
      stop('не подтверждены адресат и ID записи');
    const stored = posts[0];
    const normalize = s => s.replace(/\r\n/g, '\n').trim();
    if (typeof stored.text !== 'string' || normalize(stored.text) !== normalize(text))
      stop('текст не совпадает');
    const photos = Array.isArray(stored.attachments)
      ? stored.attachments.filter(a => a?.type === 'photo') : [];
    if (photos.length !== 1 || photos[0]?.photo?.owner_id !== photo.ownerId ||
        photos[0]?.photo?.id !== photo.id)
      stop('ожидаемое фото отсутствует или не совпадает');
  }
  async function send(item) {
    requireToken(item.ch);
    if (item.ch === 'tg') {
      const dest = { chat_id: item.destination.chat, message_thread_id: item.destination.thread };
      let result;
      if (!item.media) {
        result = await tg('sendMessage', { ...dest, text: item.text, link_preview_options: { is_disabled: true } });
      } else {
        const fd = new FormData();
        for (const [k, v] of Object.entries(dest)) fd.set(k, String(v));
        fd.set('caption', item.text);
        fd.set('photo', new Blob([item.media.bytes], { type: item.media.type }), item.media.name);
        result = await tg('sendPhoto', fd);
      }
      if (result.chat?.id !== item.destination.chat || !validResult('tg', [result.message_id]))
        die('Telegram: неподтверждённый адресат или ID');
      return [result.message_id];
    }
    const r = await vk('groups.getById', { group_id: item.destination.group });
    const g = (r.groups ?? r)[0];
    if (!Number.isSafeInteger(g?.id) || g.id <= 0 ||
        (String(g.id) !== item.destination.group && g.screen_name?.toLowerCase() !== item.destination.group.toLowerCase()))
      die('VK: не подтверждена группа');
    const att = item.media ? await vkPhoto(g, item.media) : null;
    const post = await vk('wall.post', { owner_id: String(-g.id), from_group: '1',
      message: item.text, attachments: att?.value ?? '' });
    if (!Number.isSafeInteger(post.post_id) || post.post_id <= 0) die('VK: отсутствует ID поста');
    if (att) await verifyVkPhotoPost(g.id, post.post_id, item.text, att);
    return 'https://vk.ru/wall-' + g.id + '_' + post.post_id;
  }
  return { requireToken, send };
}

export async function runPublisher({ root, legacy, config, journal, snapshot, sender, dry = false,
  now = today(), postId = '', channel = '', log = console.log, beforeSend = () => {} }) {
  const manual = Boolean(postId || channel);
  if (manual && (!validId(postId) || !channels.includes(channel))) die('Укажите id и канал (tg/vk) вместе');
  const posts = loadQueue(root, legacy);
  if (manual && !posts.some(p => p.id === postId && p.targets.includes(channel))) die('Пост/канал не найден в активной очереди');
  // A pending intent blocks the whole publisher. Never infer failure from elapsed time.
  const pending = Object.entries(snapshot.state.entries).filter(([, row]) => row.status === 'intent');
  if (pending.length) {
    for (const [key, row] of pending) log('STOP: нужна сверка ' + key + ' attempt=' + row.attempt);
    return 1;
  }
  const ready = [];
  for (const p of posts) {
    for (const ch of p.targets) {
      if (manual && (p.id !== postId || ch !== channel)) continue;
      const key = keyOf(p.id, ch), prior = snapshot.state.entries[key];
      if (prior?.status === 'published') { log('Уже опубликовано: ' + key); continue; }
      if (!p.approved) { log('Черновик: ' + key); if (manual) die('Пост не утверждён'); continue; }
      if (p.date > now) { log('Будущий пост: ' + key); if (manual) die('Дата ещё не наступила'); continue; }
      if (!manual && (p.date < now || prior?.status === 'retry')) { log('Только ручное решение: ' + key); continue; }
      const item = prepare(root, p, ch, config);
      if (prior?.status === 'retry' && prior.digest !== item.digest) die('Повтор для изменённого содержимого запрещён: ' + key);
      ready.push(item);
    }
  }
  log('К публикации: ' + ready.length);
  if (dry) {
    for (const item of ready) log('План: ' + keyOf(item.id, item.ch) + ' sha256=' + item.digest);
    return 0;
  }
  // Validate the entire selected batch (including keys) before reserving a post.
  for (const item of ready) sender.requireToken(item.ch);
  for (const item of ready) {
    beforeSend();
    snapshot = journal.begin(snapshot, item.id, item.ch, item.digest, manual);
    log('Намерение сохранено: ' + keyOf(item.id, item.ch) + ' attempt=' + snapshot.state.entries[keyOf(item.id, item.ch)].attempt);
    beforeSend(); // stale-version failure leaves intent pending, even if no API call occurred.
    const result = await sender.send(item);
    snapshot = journal.complete(snapshot, item.id, item.ch, result);
    log('Опубликовано и подтверждено: ' + keyOf(item.id, item.ch));
  }
  return 0;
}

async function main() {
  const [mode = 'dry-run', ...args] = process.argv.slice(2);
  const legacy = JSON.parse(fs.readFileSync(path.join(ROOT, 'social', 'published.json'), 'utf8'));
  const config = JSON.parse(fs.readFileSync(path.join(ROOT, 'social', 'config.json'), 'utf8'));
  const journal = new GitJournal(ROOT, legacy);
  const report = [];
  const log = message => { console.log(message); report.push(message); };
  try {
    if (mode === 'journal-init' || mode === 'journal-resolve') {
      // Explicit operator-only commands; never exposed in workflow_dispatch.
      if (process.env.GITHUB_ACTIONS === 'true' || args[0] !== '--operator-confirmed')
        die('Только оператор после остановки издателя: нужен --operator-confirmed');
      journal.assertCurrentMain();
      journal.git(['diff', '--quiet', 'HEAD', '--', 'social/published.json']);
      if (mode === 'journal-init' && args.length === 1) {
        journal.init(); log('Журнал создан и подтверждён.');
      } else if (mode === 'journal-resolve' && (args.length === 5 || args.length === 6)) {
        const [, id, ch, attempt, outcome, raw] = args;
        journal.resolve(id, ch, attempt, outcome, raw === undefined ? undefined : JSON.parse(raw));
        log('Сверка сохранена.');
      } else die('Некорректные параметры оператора');
      return;
    }
    if (!['publish','dry-run','dry-run-legacy'].includes(mode) || ![0,2].includes(args.length))
      die('Режимы: dry-run, dry-run-legacy, publish [id tg|vk]');
    if (mode === 'publish') {
      if (process.env.GITHUB_ACTIONS !== 'true' || process.env.GITHUB_REF !== 'refs/heads/main' ||
          !['pilot','auto'].includes(process.env.SOCIAL_PUBLISH_MODE)) die('Публикация не разрешена');
      const event = process.env.GITHUB_EVENT_NAME;
      if ((event === 'schedule' && (args.length !== 0 || process.env.SOCIAL_PUBLISH_MODE !== 'auto')) ||
          (event === 'workflow_dispatch' && (args.length !== 2 || !validId(args[0]) || !channels.includes(args[1]))) ||
          !['schedule','workflow_dispatch'].includes(event)) die('Неверный режим запуска');
      journal.assertCurrentMain();
    }
    if (mode === 'dry-run-legacy') log('Предварительный офлайн-план: только исторический published.json.');
    const snapshot = mode === 'dry-run-legacy' ? { sha: null, state: seedLegacy(legacy) } : journal.read();
    const sender = createSender({ tgToken: process.env.TG_BOT_TOKEN, vkToken: process.env.VK_TOKEN });
    process.exitCode = await runPublisher({ root: ROOT, legacy, config, journal, snapshot, sender,
      dry: mode !== 'publish', postId: args[0], channel: args[1], log,
      beforeSend: () => journal.assertCurrentMain() });
  } catch (error) {
    // All API/Git errors above are deliberately sanitized; no raw provider payload or token.
    // Unexpected exception messages (e.g. malformed server JSON) are not printed.
    const message = error instanceof SyntaxError ? 'Повреждён JSON. STOP.' : error.message;
    log('STOP: ' + String(message).replaceAll(process.env.TG_BOT_TOKEN || '\0', '[redacted]')
      .replaceAll(process.env.VK_TOKEN || '\0', '[redacted]'));
    process.exitCode = 1;
  } finally {
    if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, '### Автопостинг\n' + report.map(s => '- ' + s).join('\n') + '\n');
  }
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
