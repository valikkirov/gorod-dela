import fs from 'node:fs';
import path from 'node:path';
import { alias, check, digest, fields, parse, positive, sha, unique, utc } from '../common.mjs';
import { privatePath, privateText } from '../private-files.mjs';

const serviceId = 'service-alert';
const telegramReads = new Set(['getMe', 'getChat', 'getChatMember']);
const telegramWrites = new Set(['sendMessage', 'sendVideo', 'sendPhoto', 'sendMediaGroup']);

// No credentials are accepted in the queue, config, arguments or v1 environment variables.
// Prevent accidental serialization of a binding (including its numerical destination).
function binding(dest, rule, token) {
  const b = { destination: digest(dest) };
  Object.defineProperties(b, { token: { value: token }, rule: { value: rule } });
  return Object.freeze(b);
}

function telegramRule(rule, legacy) {
  fields(rule, ['adapter', 'chat', 'thread', 'botId', 'keySha256']);
  check(rule.adapter === 'telegram' && positive(-rule.chat) && typeof rule.chat === 'number' &&
    rule.chat !== Number(legacy.telegram.chat) && positive(rule.botId) &&
    Number.isSafeInteger(rule.thread) && rule.thread >= 0, 'test Telegram destination required');
}

function checkPermit(permit, config, jobs, state, legacy, now) {
  check(Number.isSafeInteger(legacy.telegram.chat) && legacy.telegram.chat !== 0 &&
    (positive(legacy.vk.group) || (typeof legacy.vk.group === 'string' && legacy.vk.group.trim())),
  'v1 destination exclusions unavailable');
  fields(permit, ['version', 'environment', 'enabled', 'storeId', 'issuedAt', 'expiresAt', 'targets', 'digests'], ['alerts']);
  const start = utc(permit.issuedAt), end = utc(permit.expiresAt);
  check(permit.version === 1 && permit.environment === 'isolated-test' && permit.enabled === true &&
    start <= now && now < end && end - start <= 86400000, 'inactive test permit');
  check(state.profile === 'staging' && state.id === permit.storeId && now >= state.lastClock,
    'test store or clock mismatch');
  fields(permit.targets, Object.keys(config.targets));
  check(!Object.hasOwn(config.targets, serviceId), 'reserved service destination');
  check(unique(permit.digests).every(x => typeof x === 'string' && /^[a-f0-9]{64}$/.test(x)), 'invalid permitted digests');
  for (const [id, dest] of Object.entries(config.targets)) {
    const rule = permit.targets[alias(id)];
    check(dest.adapter === rule?.adapter && dest.enabled, 'destination not allowed');
    if (dest.adapter === 'telegram') {
      telegramRule(rule, legacy);
      check(dest.chat === rule.chat && Object.values(dest.threads).every(n => n === rule.thread),
        'Telegram chat or topic not permitted');
    } else {
      fields(rule, ['adapter', 'group', 'userId', 'keySha256']);
      check(dest.adapter === 'vk' && positive(rule.group) && positive(rule.userId) &&
        dest.group === rule.group && rule.group !== Number(legacy.vk.group), 'numeric test VK group required');
    }
  }
  for (const job of jobs) {
    const rule = permit.targets[job.targetId];
    check(job.sourceType === 'smoke' && permit.digests.includes(job.digest) &&
      (job.adapter !== 'telegram' || (job.thread ? job.dest.threads[job.thread] : 0) === rule.thread),
    'unapproved smoke-test material or topic');
  }
  check(config.notifications === Boolean(permit.alerts), 'alert permission mismatch');
  if (permit.alerts) {
    telegramRule(permit.alerts, legacy);
    check(Object.values(permit.targets).every(r => r.chat !== permit.alerts.chat &&
      r.botId !== permit.alerts.botId), 'use a separate alert chat and bot');
  }
  return end;
}

// Check the final wire parameters as well as the queue. No generic API proxy, screen
// names, redirects or messages uploads (peer_id=0 is not a pinned community).
function authorize(rule, { service, method, params, write }, serviceAlert) {
  if (rule.adapter === 'telegram') {
    const value = k => params instanceof FormData ? params.get(k) : params[k];
    check(service === 'telegram' && (write ? telegramWrites : telegramReads).has(method),
      'forbidden Telegram method');
    if (method !== 'getMe') check(String(value('chat_id')) === String(rule.chat), 'wrong Telegram recipient');
    if (write) check(String(value('message_thread_id') ?? 0) === String(rule.thread) &&
      (!serviceAlert || method === 'sendMessage'), 'wrong topic or alert method');
    return;
  }
  if (service === 'upload') {
    check(write && params instanceof FormData && params.has('photo'), 'invalid VK upload');
    return;
  }
  check(service === 'vk' && !Object.hasOwn(params, 'access_token'), 'forbidden VK request');
  if (method === 'wall.post') {
    check(write && params.owner_id === -rule.group && params.from_group === 1, 'wrong VK wall');
  } else if (['users.get', 'account.getAppPermissions'].includes(method)) {
    check(!write && !Object.keys(params).length, 'unexpected VK identity request');
  } else {
    check(['groups.getById', 'photos.getWallUploadServer', 'photos.saveWallPhoto'].includes(method) &&
      !!write === (method === 'photos.saveWallPhoto') && params.group_id === rule.group, 'forbidden VK method or group');
  }
}

export function stagingIO({ config, jobs, state, permitFile, credentials, clock = Date.now, fetchImpl = globalThis.fetch }) {
  const text = privateText(permitFile);
  const permit = parse(text);
  const legacy = parse(fs.readFileSync(new URL('../../../../social/config.json', import.meta.url), 'utf8'));
  const expires = checkPermit(permit, config, jobs, state, legacy, clock());
  const secrets = privatePath(credentials, true);
  const targets = { ...config.targets };
  if (permit.alerts) targets[serviceId] = { adapter: 'telegram', chat: permit.alerts.chat, threads: { ops: permit.alerts.thread } };
  const bindings = {}, paths = new Map();
  for (const [id, dest] of Object.entries(targets)) {
    const rule = id === serviceId ? permit.alerts : permit.targets[id];
    const kind = id === serviceId ? 'alerts' : dest.adapter;
    const file = path.join(secrets, kind + '-test.token');
    const token = privateText(file);
    check(sha(token) === rule.keySha256 && token.length <= 2048 && (dest.adapter === 'telegram'
      ? /^\d+:[A-Za-z0-9_-]{20,}$/.test(token) && token.split(':')[0] === String(rule.botId)
      : /^[a-zA-Z0-9._-]{20,}$/.test(token)), 'invalid test credential');
    bindings[id] = binding(dest, rule, token);
    paths.set(file, rule.keySha256);
  }
  const allowed = new Set(jobs.map(j => j.key + ':' + j.digest));
  const assertActive = () => {
    const now = clock();
    check(now >= utc(permit.issuedAt) && now < expires && text === privateText(permitFile),
      'test permit expired or changed');
    for (const [file, hash] of paths) check(sha(privateText(file)) === hash, 'test credential changed');
  };
  return {
    staging: true, bindings: Object.freeze(bindings), assertActive, expires,
    storeId: state.id,
    toJSON: () => ({ staging: true }),
    legacyVk: String(legacy.vk.group).toLowerCase(),
    checkJob(job) {
      check(allowed.has(job.key + ':' + job.digest) && bindings[job.targetId]?.destination === digest(job.dest),
        'test job changed');
    },
    authorize(job, request) {
      const serviceAlert = job.targetId === serviceId;
      if (request.write && !serviceAlert) this.checkJob(job);
      authorize(bindings[job.targetId].rule, request, serviceAlert);
    },
    alertJob: permit.alerts ? { targetId: serviceId, dest: targets[serviceId], thread: 'ops', retry: config.retry } : null,
    async fetch(url, init) {
      assertActive();
      try {
        return await fetchImpl(url, { ...init, redirect: 'error', credentials: 'omit', referrerPolicy: 'no-referrer' });
      } catch {
        // Node errors can include the entire URL or input body.
        throw new Error('test transport unavailable');
      }
    },
  };
}
