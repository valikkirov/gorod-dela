import fs from 'node:fs';
import path from 'node:path';
import { check } from '../common.mjs';
import { normalizeError } from './http.mjs';

function executeStep({ job, io, before }) {
  check(io.packageDir && fs.lstatSync(io.packageDir).isDirectory(), 'private package directory required');
  const name = job.contentId + '-' + job.targetId + '-' + job.digest.slice(0, 16);
  const dir = path.join(io.packageDir, name);
  before(true);
  fs.mkdirSync(dir, { mode: 0o700 });
  const write = (file, data) => fs.writeFileSync(path.join(dir, file), data, { flag: 'wx', mode: 0o600, flush: true });
  const media = job.assets.map(a => {
    const file = a.id + path.extname(a.path);
    write(file, a.data);
    return file;
  });
  write('post.txt', job.text);
  write('target.json', JSON.stringify({
    key: job.key, account: job.account, scheduledAt: job.scheduledAt, expiresAt: job.expiresAt,
    timezone: job.timezone, digest: job.digest, link: job.link, media,
  }, null, 2));
  write('README.txt', 'Сверьте назначение, срок, согласование и отсутствие дубля. Используйте post.txt и медиа по порядку из target.json. После публикации подтвердите фактический ID или ссылку через confirm-manual.\n');
  return { remoteId: name };
}

export const manual = {
  capabilities: { offline: true },
  validate() {},
  buildPlan: () => [{ id: 'package', last: true, manual: true }],
  healthReadOnly: () => 'offline',
  executeStep, normalizeError,
};
