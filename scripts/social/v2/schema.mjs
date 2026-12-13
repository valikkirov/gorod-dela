import { alias, check, digest, fields, local, positive, unique, utc } from './common.mjs';

function limits(value) {
  fields(value, ['perDay', 'perRun', 'intervalMinutes']);
  check(positive(value.perDay) && positive(value.perRun) && value.perRun <= value.perDay &&
    Number.isSafeInteger(value.intervalMinutes) && value.intervalMinutes >= 0 &&
    value.intervalMinutes <= 1440, 'invalid account limits');
}

export function configSchema(config) {
  fields(config, ['schemaVersion', 'mode', 'retry', 'limits', 'targets', 'notifications']);
  check(config.schemaVersion === 2 && config.mode === 'test' && typeof config.notifications === 'boolean',
    'only v2 test configuration supported');
  limits(config.limits);
  const r = config.retry;
  fields(r, ['attempts', 'baseMs', 'maxMs', 'timeoutMs']);
  check(Object.values(r).every(positive) && r.attempts <= 10 && r.baseMs <= r.maxMs &&
    r.maxMs <= 3600000 && r.timeoutMs <= 120000, 'invalid retry policy');
  const accounts = new Map(), bindings = new Map();
  check(config.targets && Object.getPrototypeOf(config.targets) === Object.prototype &&
    Object.keys(config.targets).length > 0, 'no destinations');
  for (const [id, dest] of Object.entries(config.targets)) {
    alias(id);
    const required = ['adapter', 'account', 'enabled', 'timezone'];
    check(['telegram', 'vk', 'manual'].includes(dest?.adapter), 'unknown adapter');
    if (dest.adapter === 'telegram') {
      fields(dest, [...required, 'chat', 'threads'], ['limits']);
      check(Number.isSafeInteger(dest.chat) && dest.chat !== 0 && dest.threads &&
        Object.getPrototypeOf(dest.threads) === Object.prototype, 'invalid Telegram destination');
      for (const [name, thread] of Object.entries(dest.threads)) {
        alias(name);
        check(Number.isSafeInteger(thread) && thread >= 0, 'invalid thread');
      }
    } else if (dest.adapter === 'vk') {
      fields(dest, [...required, 'group'], ['limits']);
      check(positive(dest.group) || (typeof dest.group === 'string' &&
        /^[a-zA-Z0-9_.]{1,64}$/.test(dest.group)), 'invalid VK group');
    } else {
      fields(dest, [...required, 'source'], ['limits']);
      alias(dest.source);
    }
    alias(dest.account);
    check(typeof dest.enabled === 'boolean', 'invalid switch');
    if (dest.limits !== undefined) limits(dest.limits);
    local(0, dest.timezone);
    const binding = dest.adapter + ':' + (dest.chat ?? dest.group ?? dest.account);
    const policy = digest([binding, dest.timezone, dest.limits ?? config.limits]);
    check((accounts.get(dest.account) ?? policy) === policy &&
      (bindings.get(binding) ?? dest.account) === dest.account, 'inconsistent account binding or limits');
    accounts.set(dest.account, policy);
    bindings.set(binding, dest.account);
  }
  return config;
}

export function manifestSchema(m, config) {
  fields(m, ['schemaVersion', 'contentId', 'revision', 'campaignId', 'language', 'status', 'source', 'assets', 'targets'], ['link']);
  check(m.schemaVersion === 2 && positive(m.revision), 'invalid schema version or revision');
  alias(m.contentId);
  alias(m.campaignId);
  check(['ru', 'en'].includes(m.language) && ['draft', 'in_review', 'approved', 'cancelled'].includes(m.status),
    'invalid language or status');
  fields(m.source, ['type', 'ref']);
  alias(m.source.type);
  check(typeof m.source.ref === 'string' && m.source.ref.trim().length > 0, 'invalid source');
  check(Array.isArray(m.assets) && m.assets.length <= 10 && Array.isArray(m.targets) && m.targets.length,
    'invalid assets or targets');
  const ids = unique(m.assets.map(a => {
    fields(a, ['id', 'path', 'type']);
    return alias(a.id);
  }));
  unique(m.targets.map(t => {
    fields(t, ['targetId', 'adapter', 'scheduledAt', 'expiresAt', 'timezone', 'textFile', 'assetIds'], ['thread']);
    const dest = config.targets[alias(t.targetId)];
    check(dest && dest.adapter === t.adapter, 'unknown target or mismatched adapter');
    check(utc(t.scheduledAt) < utc(t.expiresAt), 'invalid publication window');
    local(0, t.timezone);
    check(typeof t.textFile === 'string' && t.textFile.endsWith('.md'), 'invalid text file');
    check(unique(t.assetIds).every(id => ids.includes(id)), 'unknown asset');
    if (t.thread !== undefined) check(t.adapter === 'telegram' && Object.hasOwn(dest.threads, alias(t.thread)), 'unknown thread');
    return t.targetId;
  }));
}
