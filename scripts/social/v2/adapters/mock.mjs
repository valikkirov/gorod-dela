import { check, digest } from '../common.mjs';

// Keep the identity check private. A copied marker or a substituted fetch
// must never turn a remote mock run into a staging request.
const clients = new WeakMap();
export function isMockIO(io) {
  return clients.has(io) && clients.get(io) === io.fetch &&
    !io.staging && !io.authorize && !io.assertActive && !io.checkJob;
}

// Deliberately closed transport. Never reads or delegates to global fetch.
export function mockIO(config, packageDir, { alertStoreId, intercept } = {}) {
  const bindings = Object.fromEntries(Object.entries(config.targets).map(([id, dest]) =>
    [id, { destination: digest(dest), token: 'fixture' }]));
  let alertJob;
  if (config.notifications && alertStoreId) {
    const targetId = 'service-alert';
    const dest = { adapter: 'telegram', chat: -303, threads: { ops: 0 } };
    check(!bindings[targetId], 'reserved alert target');
    bindings[targetId] = { destination: digest(dest), token: 'fixture' };
    alertJob = { targetId, dest, thread: 'ops', retry: config.retry };
  }
  let next = 100;
  const io = {
    bindings, packageDir, alertJob, storeId: alertStoreId, sleep: async () => {},
    async fetch(url, init) {
      if (!intercept) return respond(url, init);
      let called = false;
      return intercept(url, init, () => {
        check(!called, 'mock effect already executed');
        called = true;
        return respond(url, init);
      });
    },
  };
  clients.set(io, io.fetch);
  return io;

  function respond(url, { body }) {
    const method = new URL(url).pathname.split('/').at(-1);
    const fields = typeof body === 'string' ? JSON.parse(body) : Object.fromEntries(body);
    const ok = result => Response.json({ ok: true, result });
    const vk = response => Response.json({ response });
    const msg = () => ({ message_id: ++next, chat: { id: Number(fields.chat_id) } });
    switch (method) {
      case 'getMe': return ok({ id: 1 });
      case 'getChat': return ok({ id: fields.chat_id });
      case 'getChatMember': return ok({ status: 'administrator', can_post_messages: true });
      case 'sendMessage':
      case 'sendVideo':
      case 'sendPhoto': return ok(msg());
      case 'sendMediaGroup': return ok(JSON.parse(fields.media).map(msg));
      case 'groups.getById':
        return vk({ groups: [{ id: Number(fields.group_id) || 202, screen_name: fields.group_id, can_post: 1 }] });
      case 'photos.getWallUploadServer':
      case 'photos.getMessagesUploadServer': return vk({ upload_url: 'https://mock.vk.ru/upload' });
      case 'upload': return Response.json({ server: 123, photo: '[{}]', hash: 'demo' });
      case 'photos.saveWallPhoto':
      case 'photos.saveMessagesPhoto': return vk([{ id: ++next, owner_id: -202 }]);
      case 'wall.post': return vk({ post_id: ++next });
      default: throw new Error('unsupported mock method');
    }
  }
}
