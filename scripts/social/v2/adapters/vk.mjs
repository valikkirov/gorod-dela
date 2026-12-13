import { check, positive } from '../common.mjs';
import { normalizeError, Refusal, request } from './http.mjs';

// VKCOM/vk-api-schema 5.199 checked 2026-12-13: wall.post lists user access only.
// The messages fallback covers photos, never wall permissions. Text cap is local policy.
const capabilities = { photos: 10, text: 16384, version: '5.199' };

function validate({ assets, text }) {
  check(assets.length <= capabilities.photos && assets.every(a => a.type.startsWith('image/')) &&
    text.length <= capabilities.text, 'unsupported VK post');
}

function buildPlan({ assets }) {
  return [...assets.flatMap((_, asset) => [
    { id: 'upload-' + asset, asset, upload: true },
    { id: 'save-' + asset, asset },
  ]), { id: 'wall.post', public: true, last: true }];
}

function nextStep(step, delivery) {
  if (step && delivery.fallback?.[step.asset]) {
    const id = 'messages-' + step.asset;
    if (!delivery.receipts.some(r => r.id === id)) return { id, asset: step.asset, upload: true };
  }
  return step;
}

function vk(ctx, method, params, write = false) {
  return request(ctx, { service: 'vk', method, params, write });
}

async function group(ctx) {
  const group_id = ctx.job.dest.group;
  if (ctx.io.staging) {
    const [user] = await vk(ctx, 'users.get', {});
    check(user?.id === ctx.io.bindings[ctx.job.targetId].rule.userId, 'unexpected VK test account');
    // User-token scope mask. can_post alone does not grant API write access.
    const mask = await vk(ctx, 'account.getAppPermissions', {});
    check(positive(mask) && (mask & 8192) && (mask & 4), 'VK wall and photos scopes required');
  }
  const result = await vk(ctx, 'groups.getById', { group_id, fields: 'can_post' });
  const g = (result.groups ?? result)[0];
  if (ctx.io.staging) {
    check(g.id === group_id && [1, 2].includes(g.is_closed) && typeof g.screen_name === 'string' &&
      g.screen_name.toLowerCase() !== ctx.io.legacyVk && (g.can_post === 1 || g.can_post === true),
    'expected a writable private VK test group');
  } else {
    check(positive(g.id) && (String(g.id) === String(group_id) || g.screen_name === group_id), 'VK group mismatch');
  }
  return g;
}

async function upload(ctx, group_id) {
  const { step, delivery, job } = ctx;
  let messages = Boolean(delivery.fallback?.[step.asset]);
  let server;
  if (!messages) {
    try {
      server = await vk(ctx, 'photos.getWallUploadServer', { group_id });
    } catch (error) {
      if (ctx.io.staging || !(error instanceof Refusal) || error.code !== 27) throw error;
      messages = true;
    }
  }
  if (messages) server = await vk(ctx, 'photos.getMessagesUploadServer', { peer_id: '0' });
  const { id, data, type } = job.assets[step.asset];
  const params = new FormData();
  params.set('photo', new Blob([data], { type }), id + '.' + type.split('/')[1]);
  const sent = await request(ctx, { service: 'upload', uploadUrl: server.upload_url, params, write: true });
  check(typeof sent.photo === 'string' && sent.photo && typeof sent.hash === 'string' &&
    sent.hash && Number.isSafeInteger(sent.server), 'missing upload receipt');
  return { remoteId: 'upload-' + sent.server, transient: {
    messages, fields: { photo: sent.photo, hash: sent.hash, server: sent.server },
  } };
}

async function save(ctx, group_id) {
  const { delivery, step } = ctx;
  const prefix = delivery.fallback?.[step.asset] ? 'messages-' : 'upload-';
  const { messages, fields } = delivery.transient[prefix + step.asset];
  let photos;
  try {
    photos = messages ? await vk(ctx, 'photos.saveMessagesPhoto', fields, true)
      : await vk(ctx, 'photos.saveWallPhoto', { ...fields, group_id }, true);
  } catch (error) {
    if (!ctx.io.staging && !messages && error instanceof Refusal && error.code === 27) throw new Refusal('fallback');
    throw error;
  }
  const [photo] = photos;
  check(positive(photo?.id) && Number.isSafeInteger(photo.owner_id) && photo.owner_id &&
    (!photo.access_key || /^[\w-]+$/.test(photo.access_key)), 'missing VK photo receipt');
  return {
    remoteId: 'photo' + photo.owner_id + '_' + photo.id,
    transient: photo.access_key,
    consumed: ['upload-' + step.asset, 'messages-' + step.asset],
  };
}

async function executeStep(ctx) {
  const { step, delivery, job } = ctx;
  const { id } = await group(ctx);
  if (step.upload) return upload(ctx, id);
  if (!step.public) return save(ctx, id);
  const attachments = job.assets.map((_, i) => {
    const key = 'save-' + i;
    const access = delivery.transient?.[key];
    return delivery.receipts.find(r => r.id === key).remoteId + (access ? '_' + access : '');
  });
  const result = await vk(ctx, 'wall.post', {
    owner_id: -id, from_group: 1, message: job.text, attachments: attachments.join(','),
  }, true);
  check(positive(result.post_id), 'missing wall receipt');
  return { remoteId: result.post_id };
}

async function healthReadOnly(ctx) {
  const g = await group(ctx);
  check(g.can_post === 1 || g.can_post === true, 'VK rights unconfirmed');
  return 'read_only';
}

export const vkWall = { capabilities, validate, buildPlan, nextStep, executeStep, healthReadOnly, normalizeError };
