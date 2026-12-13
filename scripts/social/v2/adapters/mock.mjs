import { digest } from '../common.mjs';

// Deliberately closed transport. The CLI cannot instantiate a network transport.
export function mockIO(config, packageDir) {
  const bindings = Object.fromEntries(Object.entries(config.targets).map(([id, dest]) =>
    [id, { destination: digest(dest), token: 'fixture' }]));
  let next = 100;
  return {
    bindings, packageDir, sleep: async () => {},
    async fetch(url, { body }) {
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
    },
  };
}
