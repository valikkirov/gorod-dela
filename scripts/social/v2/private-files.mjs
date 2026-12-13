import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { check } from './common.mjs';

const project = fs.realpathSync(fileURLToPath(new URL('../../../', import.meta.url)));

// Secrets and operational state belong to the service account, outside the checkout.
export function privatePath(name, directory = false) {
  check(typeof name === 'string' && name, 'private path required');
  const file = path.resolve(name);
  check(file !== project && !file.startsWith(project + path.sep) && fs.realpathSync(file) === file,
    'private path must be outside Git and contain no symlinks');
  const stat = fs.lstatSync(file);
  check(stat.uid === process.getuid() && !(stat.mode & 0o077) &&
    (directory ? stat.isDirectory() : stat.isFile() && stat.nlink === 1), 'check private file owner and permissions');
  return file;
}

export function privateText(file) {
  const fd = fs.openSync(privatePath(file), fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const stat = fs.fstatSync(fd);
    check(stat.uid === process.getuid() && !(stat.mode & 0o077) && stat.nlink === 1 &&
      stat.isFile() && stat.size > 0 && stat.size <= 65536, 'invalid private file');
    return fs.readFileSync(fd, 'utf8').trim();
  } finally {
    fs.closeSync(fd);
  }
}
