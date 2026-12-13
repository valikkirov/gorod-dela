import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { check, sha } from './common.mjs';

export function inside(root, name) {
  check(typeof name === 'string' && !/[\0\\:]/.test(name), 'invalid relative path');
  let file = path.resolve(root);
  check(!fs.lstatSync(file).isSymbolicLink(), 'symlink root');
  for (const part of name.split('/')) {
    check(part && part !== '..' && part !== '.', 'invalid path component');
    file = path.join(file, part);
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    check(stat && !stat.isSymbolicLink(), 'file missing or symlink');
  }
  return file;
}

export function bytes(root, name, max = 256000) {
  const file = inside(root, name);
  const stat = fs.lstatSync(file);
  check(stat.isFile() && stat.size > 0 && stat.size <= max, 'invalid file or size');
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const data = Buffer.alloc(stat.size);
    check(fs.readSync(fd, data) === stat.size && fs.fstatSync(fd).size === stat.size, 'file changed');
    return data;
  } finally {
    fs.closeSync(fd);
  }
}

export function readText(root, name) {
  const data = bytes(root, name);
  const text = data.toString('utf8');
  check(data.equals(Buffer.from(text)), 'invalid UTF-8');
  return text;
}

const formats = {
  'image/jpeg': ['mjpeg', 'jpeg_pipe', /\.jpe?g$/i],
  'image/png': ['png', 'png_pipe', /\.png$/i],
  'video/mp4': ['h264', 'mov,mp4,m4a,3gp,3g2,mj2', /\.mp4$/i],
};

// Probe the exact bytes used for approval and upload. No shell, file names or network protocols.
export function media(root, asset) {
  const { type, path: name } = asset;
  check(Object.hasOwn(formats, type) && formats[type][2].test(name), 'unsupported MIME or extension');
  const video = type === 'video/mp4';
  const data = bytes(root, name, video ? 50000000 : 10000000);
  if (video) check(data.toString('ascii', 4, 8) === 'ftyp' && data.toString('ascii', 8, 12) !== 'qt  ', 'expected MP4');
  const result = spawnSync('ffprobe', [
    '-v', 'error', '-protocol_whitelist', 'pipe', '-format_whitelist', 'jpeg_pipe,png_pipe,mov',
    '-show_entries', 'stream=codec_type,codec_name,width,height,duration:format=format_name', '-of', 'json', 'pipe:0',
  ], { input: data, timeout: 10000, maxBuffer: 65536, env: { PATH: process.env.PATH } });
  check(result.status === 0 && !result.stderr.length, 'invalid media or ffprobe unavailable');
  const { streams, format } = JSON.parse(result.stdout);
  const tracks = streams.filter(s => s.codec_type === 'video');
  const { width, height, duration, codec_name } = tracks[0] ?? {};
  check(tracks.length === 1 && format.format_name === formats[type][1] && codec_name === formats[type][0] &&
    width > 0 && height > 0 && width + height <= 10000 && Math.max(width / height, height / width) <= 20,
    'invalid media format or dimensions');
  if (video) check(Number(duration) > 0 && Number(duration) <= 3600, 'invalid video duration');
  return { ...asset, data, hash: sha(data), width, height, duration: Number(duration) || undefined };
}
