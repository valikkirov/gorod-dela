import { check, positive } from '../common.mjs';
import { normalizeError, request } from './http.mjs';

// TDLib OptionManager.cpp and MessageContent.cpp checked 2026-12-13 (4096/1024/10).
// Cloud sendVideo cap from the 2026-12-10 specification, https://core.telegram.org/bots/api.
// Use conservative UTF-16 bounds, plain text, never interpret Markdown as entities.
const capabilities = { message: 4096, caption: 1024, album: 10, mp4Bytes: 50000000, thread: true };

function segments(text) {
  const parts = [];
  let part = '';
  for (const { segment } of new Intl.Segmenter('und', { granularity: 'grapheme' }).segment(text)) {
    check(segment.length <= capabilities.message, 'oversized grapheme');
    if (part.length + segment.length > capabilities.message) {
      parts.push(part);
      part = '';
    }
    part += segment;
  }
  parts.push(part);
  check(parts.every(s => s.trim()), 'empty Telegram segment');
  return parts;
}

function validate(job) {
  check(job.assets.length <= capabilities.album &&
    (!job.assets.some(a => a.type === 'video/mp4') || job.assets.length === 1), 'unsupported Telegram album');
}

function buildPlan({ text, assets }) {
  const steps = [];
  const caption = assets.length && text.length <= capabilities.caption ? text : undefined;
  if (assets.length) {
    const method = assets.length > 1 ? 'sendMediaGroup' : assets[0].type === 'video/mp4' ? 'sendVideo' : 'sendPhoto';
    steps.push({ id: method, method, caption, public: true });
  }
  if (!caption) {
    segments(text).forEach((part, i) => steps.push({ id: 'text-' + i, method: 'sendMessage', text: part, public: true }));
  }
  steps.at(-1).last = true;
  return steps;
}

async function executeStep(ctx) {
  const { job, step } = ctx;
  if (ctx.io.staging) await healthReadOnly(ctx);
  const thread = job.thread ? job.dest.threads[job.thread] : 0;
  const common = { chat_id: job.dest.chat, ...(thread ? { message_thread_id: thread } : {}) };
  let params;
  if (step.method === 'sendMessage') {
    params = { ...common, text: step.text, link_preview_options: { is_disabled: true } };
  } else {
    params = new FormData();
    for (const [k, v] of Object.entries(common)) params.set(k, String(v));
    const album = job.assets.length > 1;
    const items = job.assets.map(({ data, type, id }, i) => {
      const key = album ? 'p' + i : type === 'video/mp4' ? 'video' : 'photo';
      params.set(key, new Blob([data], { type }), id + '.' + type.split('/')[1]);
      return { type: 'photo', media: 'attach://' + key, ...(i === 0 && step.caption ? { caption: step.caption } : {}) };
    });
    if (album) params.set('media', JSON.stringify(items));
    else if (step.caption) params.set('caption', step.caption);
  }
  const result = await request(ctx, { service: 'telegram', method: step.method, params, write: true });
  const album = step.method === 'sendMediaGroup';
  const messages = album ? result : [result];
  check(Array.isArray(messages) && messages.length === (album ? job.assets.length : 1) &&
    messages.every(m => positive(m.message_id) && m.chat?.id === job.dest.chat &&
      (!ctx.io.staging || !thread || m.message_thread_id === thread)), 'missing message receipt');
  return { remoteId: messages.map(m => m.message_id) };
}

async function healthReadOnly(ctx) {
  const call = (method, params) => request(ctx, { service: 'telegram', method, params });
  const me = await call('getMe', {});
  const rule = ctx.io.bindings[ctx.job.targetId].rule;
  if (ctx.io.staging) check(me.is_bot === true && me.id === rule.botId, 'unexpected test bot');
  const chat_id = ctx.job.dest.chat;
  const chat = await call('getChat', { chat_id });
  if (ctx.io.staging) check(chat.id === chat_id && ['group', 'supergroup'].includes(chat.type) &&
    !chat.username && !chat.active_usernames?.length && !chat.linked_chat_id &&
    (!rule.thread || chat.is_forum === true), 'expected an isolated private Telegram group');
  const member = await call('getChatMember', { chat_id, user_id: me.id });
  if (ctx.io.staging) check(member.user?.id === rule.botId, 'unexpected test bot membership');
  check(chat.id === chat_id && positive(me.id) && ['administrator', 'creator'].includes(member.status)
    && member.can_post_messages !== false, 'Telegram rights unconfirmed');
  return 'read_only';
}

export const telegram = { capabilities, validate, buildPlan, executeStep, healthReadOnly, normalizeError };
