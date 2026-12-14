import { setTimeout as sleep } from 'node:timers/promises';
import { check, digest, parse } from '../common.mjs';

export class Refusal extends Error {
  constructor(category, retryAfter = 0, code) {
    super(category);
    Object.assign(this, { category, retryAfter, code });
  }
}

// A rejected guard must survive transport error normalization, including VK's
// fallback on code 27 and read retries. Only the effect itself can be ambiguous.
export class BarrierFailure extends Error {}

export async function guardedEffect({ before, io }, write, effect) {
  try {
    const recheck = await before(write);
    // Nothing asynchronous between the final local checks and the effect.
    if (typeof recheck === 'function') recheck();
    check(!io.signal?.aborted, 'request cancelled');
  } catch (cause) {
    throw new BarrierFailure('request barrier failed', { cause });
  }
  return effect();
}

export function normalizeError(error, started) {
  if (error instanceof Refusal) return error;
  return new Refusal(started ? 'unknown' : 'preflight');
}

export function backoff(policy, attempt, retryAfter = 0, rand = Math.random) {
  const jitter = 1 + rand() * 0.25;
  return Math.max(retryAfter, Math.min(policy.maxMs, Math.ceil(policy.baseMs * 2 ** (attempt - 1) * jitter)));
}

function retryDelay(response, body, clock) {
  const value = response.headers.get('retry-after');
  const ms = value && !Number.isFinite(Number(value)) ? Date.parse(value) - clock() : Number(value) * 1000;
  const delay = Math.max(ms || 0, Number(body?.parameters?.retry_after ?? 0) * 1000);
  if (!Number.isSafeInteger(delay) || delay > 86400000) throw new Refusal('rate_limit');
  return delay;
}

async function json(response) {
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    check(size <= 1048576, 'response too large');
    chunks.push(chunk);
  }
  return parse(Buffer.concat(chunks).toString('utf8'));
}

async function interpret(response, service, clock) {
  if (response.status >= 500) throw new Refusal('unknown');
  const body = await json(response);
  const code = service === 'telegram' ? (body.ok === false && body.error_code) : body.error?.error_code;
  if (response.status === 429 || code === 429 || (service === 'vk' && [6, 9].includes(code))) {
    throw new Refusal('retry', retryDelay(response, body, clock), code);
  }
  if ([401, 403].includes(response.status) || [401, 403].includes(code) ||
      (service === 'vk' && [5, 7, 15, 27].includes(code))) throw new Refusal('auth', 0, code);
  if (Number.isInteger(code) && code > 0) {
    throw new Refusal(code >= 500 || (service === 'vk' && code === 10) ? 'unknown' : 'rejected', 0, code);
  }
  check(response.ok, 'unexpected HTTP status');
  if (service === 'upload') return body;
  if (service === 'telegram') {
    check(body.ok === true && body.result, 'unexpected Telegram result');
    return body.result;
  }
  check(body.response && !body.error, 'unexpected VK result');
  return body.response;
}

// No default global fetch and no environment credentials. All IO must be explicitly bound.
export async function request(ctx, { service, method, params, write = false, uploadUrl }) {
  const { job, io } = ctx;
  const binding = io.bindings[job.targetId];
  check(binding && binding.destination === digest(job.dest) && /^[\w.:-]+$/.test(binding.token) &&
    typeof binding.token === 'string' && typeof io.fetch === 'function', 'unbound destination');
  io.authorize?.(job, { service, method, params, write });
  let url, body, headers;
  if (service === 'telegram') {
    url = 'https://api.telegram.org/bot' + binding.token + '/' + method;
    if (params instanceof FormData) body = params;
    else {
      body = JSON.stringify(params);
      headers = { 'content-type': 'application/json' };
    }
  } else if (service === 'vk') {
    url = 'https://api.vk.ru/method/' + method;
    body = new URLSearchParams({ ...params, access_token: binding.token, v: '5.199' });
  } else {
    const dest = new URL(uploadUrl);
    check(service === 'upload' && dest.protocol === 'https:' && !dest.username && !dest.password &&
      !dest.port && !dest.hash && /^(?:[a-z0-9-]+\.)+(?:vk\.ru|vk\.com|userapi\.com|vkuserphoto\.ru)$/.test(dest.hostname),
      'unapproved upload server');
    url = dest.href;
    body = params;
  }

  for (let n = 1; ; n++) {
    io.assertActive?.();
    try {
      const res = await guardedEffect(ctx, write, () => io.fetch(url, {
        method: 'POST', redirect: 'error', headers, body, signal: AbortSignal.timeout(job.retry.timeoutMs),
      }));
      return await interpret(res, service, ctx.clock ?? Date.now);
    } catch (error) {
      // Mutations go back through the journal. Only reads can be retried here.
      if (error instanceof BarrierFailure || write ||
        (error instanceof Refusal && !['unknown', 'retry'].includes(error.category))) throw error;
      if (n >= job.retry.attempts) throw new Refusal('read_failed');
      await (io.sleep ?? sleep)(backoff(job.retry, n, error.retryAfter));
    }
  }
}
