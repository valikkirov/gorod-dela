// Durable v1 journal: one Git ref, no force pushes, no local-cache fallback.
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

export const STATE_REF = 'refs/heads/social-state';
export const keyOf = (id, channel) => id + ':' + channel;
export const validId = id => typeof id === 'string' && /^[a-z0-9][a-z0-9_-]{0,119}$/.test(id);
const validChannel = ch => ch === 'tg' || ch === 'vk';
const stamp = () => new Date().toISOString();
const validTime = value => typeof value === 'string' && Number.isFinite(Date.parse(value));
export function validResult(ch, value) {
  return ch === 'tg'
    ? Array.isArray(value) && value.length > 0 && value.every(n => Number.isSafeInteger(n) && n > 0)
    : ch === 'vk' && typeof value === 'string' && /^https:\/\/vk\.ru\/wall-\d+_\d+$/.test(value);
}
function fail(message) { throw new Error(message); }
function object(value) { return value !== null && typeof value === 'object' && !Array.isArray(value); }
export function seedLegacy(legacy) {
  if (!object(legacy)) fail('Некорректный published.json');
  const entries = {};
  for (const [id, targets] of Object.entries(legacy)) {
    if (!validId(id) || !object(targets) || !Object.keys(targets).length) fail('Некорректный legacy ID');
    for (const [ch, record] of Object.entries(targets)) {
      if (!validChannel(ch) || !object(record) || !validTime(record.at) || !validResult(ch, record.result))
        fail('Некорректная legacy-доставка: ' + keyOf(id, ch));
      entries[keyOf(id, ch)] = { status: 'published', legacy: true, at: record.at, result: record.result };
    }
  }
  return { schema: 1, entries };
}
export function validateJournal(state, baseline) {
  if (!object(state) || state.schema !== 1 || !object(state.entries)) fail('Повреждён или неизвестен формат журнала');
  for (const [key, required] of Object.entries(baseline.entries)) {
    if (!isDeepStrictEqual(state.entries[key], required)) fail('Потеря legacy-доставки: ' + key);
  }
  for (const [key, row] of Object.entries(state.entries)) {
    const [id, ch, extra] = key.split(':');
    if (!validId(id) || !validChannel(ch) || extra !== undefined || !object(row) || !validTime(row.at))
      fail('Некорректная запись журнала: ' + key);
    if (row.legacy === true) {
      if (!isDeepStrictEqual(row, baseline.entries[key])) fail('Неизвестная legacy-запись: ' + key);
      continue;
    }
    if (!/^[a-f0-9]{64}$/.test(row.digest ?? '') || !/^[a-f0-9-]{36}$/.test(row.attempt ?? '') ||
        !['intent','published','retry'].includes(row.status)) fail('Некорректное намерение: ' + key);
    if (row.status === 'published' && !validResult(ch, row.result)) fail('Нет корректного ID доставки: ' + key);
  }
  return state;
}

export class GitJournal {
  constructor(cwd, legacy) {
    this.cwd = cwd;
    this.baseline = seedLegacy(legacy);
  }
  git(args, input) {
    try {
      return execFileSync('git', args, { cwd: this.cwd, input, encoding: 'utf8',
        timeout: 45_000, maxBuffer: 8 * 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe'],
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }).trim();
    } catch {
      // Never surface credentials or URLs from Git stderr.
      fail('Git: операция ' + args[0] + ' не подтверждена. STOP, сверить удалённый журнал.');
    }
  }
  remoteRef(ref = STATE_REF) {
    const output = this.git(['ls-remote', 'origin', ref]);
    if (!output) return null;
    const [sha, name, extra] = output.split(/\s+/);
    if (!/^[a-f0-9]{40}$/.test(sha) || name !== ref || extra !== undefined) fail('Неоднозначный Git ref');
    return sha;
  }
  assertCurrentMain() {
    if (this.remoteRef('refs/heads/main') !== this.git(['rev-parse', 'HEAD']))
      fail('Версия не совпадает с текущим main. STOP.');
  }
  read() {
    this.git(['fetch', '--no-tags', 'origin', STATE_REF]);
    const sha = this.git(['rev-parse', 'FETCH_HEAD']);
    const state = validateJournal(JSON.parse(this.git(['show', sha + ':journal.json'])), this.baseline);
    if (this.remoteRef() !== sha) fail('Журнал изменился во время чтения. STOP.');
    return { sha, state };
  }
  write(base, next) {
    validateJournal(next, this.baseline);
    if (this.remoteRef() !== base) fail('Конфликт журнала. STOP.');
    const blob = this.git(['hash-object', '-w', '--stdin'], JSON.stringify(next, null, 2) + '\n');
    const tree = this.git(['mktree'], '100644 blob ' + blob + '\tjournal.json\n');
    const sha = this.git(['-c', 'user.name=gorod-dela-bot', '-c', 'user.email=actions@users.noreply.github.com',
      'commit-tree', tree, ...(base ? ['-p', base] : []), '-m', 'Social journal [skip ci]']);
    // The fast-forward push rejects a rival commit even if both writers read the same parent.
    // No retries on push errors and no sending after an unconfirmed push.
    this.git(['push', 'origin', sha + ':' + STATE_REF]);
    if (this.remoteRef() !== sha) fail('Не подтверждён удалённый коммит журнала. STOP.');
    return { sha, state: next };
  }
  init() {
    if (this.remoteRef() !== null) fail('Журнал уже существует. Не перезаписывать.');
    return this.write(null, this.baseline);
  }
  begin(snapshot, id, ch, digest, manual) {
    const key = keyOf(id, ch);
    const prior = snapshot.state.entries[key];
    if (Object.values(snapshot.state.entries).some(row => row.status === 'intent'))
      fail('Есть незавершённое намерение. Нужна ручная сверка.');
    if (prior && !(manual && prior.status === 'retry' && prior.digest === digest))
      fail('Повтор запрещён: ' + key);
    const row = { status: 'intent', digest, attempt: randomUUID(), at: stamp() };
    const next = structuredClone(snapshot.state);
    next.entries[key] = row;
    return this.write(snapshot.sha, next);
  }
  complete(snapshot, id, ch, result) {
    const key = keyOf(id, ch);
    const row = snapshot.state.entries[key];
    if (row?.status !== 'intent' || !validResult(ch, result)) fail('Не подтверждён ID доставки. STOP.');
    const next = structuredClone(snapshot.state);
    next.entries[key] = { ...row, status: 'published', result, at: stamp() };
    return this.write(snapshot.sha, next);
  }
  resolve(id, ch, attempt, outcome, result) {
    const snapshot = this.read(), key = keyOf(id, ch), row = snapshot.state.entries[key];
    if (row?.status !== 'intent' || row.attempt !== attempt) fail('Намерение не совпадает. STOP.');
    const next = structuredClone(snapshot.state);
    if (outcome === 'published' && validResult(ch, result))
      next.entries[key] = { ...row, status: 'published', result, at: stamp(), reconciled: true };
    else if (outcome === 'confirmed-absent' && result === undefined)
      next.entries[key] = { ...row, status: 'retry', at: stamp(), reconciled: true };
    else fail('Нужен подтверждённый результат сверки.');
    return this.write(snapshot.sha, next);
  }
}
