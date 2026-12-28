import { countRequest, checkPayload } from './yaBudget';
import { compressToBase64, decompressFromBase64 } from 'lz-string';
import type { Head } from './yaLedger';
import { vkProgress } from './vkProgress';

export interface YaSnapshot { save: string | null; savedAt: number }
export interface YaPlayerData {
  getData(keys?: string[]): Promise<Record<string, unknown>>;
  setData(data: Record<string, unknown>, flush: boolean): Promise<void>;
}
export type YaSaveStatus = 'unavailable' | 'ready' | 'writing' | 'saved' | 'failed' | 'conflict';
type Journal = { local: string; base: YaSnapshot };
const same = (a: YaSnapshot, b: YaSnapshot) => a.save === b.save && a.savedAt === b.savedAt;
const decode = (save: string) => decompressFromBase64(save);
const encode = (json: string) => compressToBase64(json);
class YaWriteTimeout extends Error {}
const progresses = (newer: string, older: string) => {
  const a = vkProgress(newer), b = vkProgress(older);
  return a.seed === b.seed && a.runId === b.runId && a.time >= b.time;
};

/** SDK не предоставляет CAS. Проверка перед записью — дополнительная защита,
 * не обещание атомарной синхронизации двух одновременно активных устройств. */
export class YandexSaveSync {
  status: YaSaveStatus = 'unavailable';
  private base?: YaSnapshot;
  private recoverable?: YaSnapshot;
  get recoveryCloud() { return !!this.recoverable; }
  async verifiedRecovery(): Promise<string | null> {
    const expected = this.recoverable;
    if (!expected?.save || !same(expected, await this.read())) return null;
    return decode(expected.save);
  }
  private pending?: string;
  private urgentPending = false;
  private attempts: number[] = [];
  private inFlight?: Promise<boolean>;
  private lastAttempt = -Infinity;
  private lastCheck = -Infinity;
  private resetting = false;
  constructor(
    private player: YaPlayerData,
    private storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> & {
      assertCurrent?(): void;
      install?(raw: string): Promise<void>;
      pendingReset?: Head['reset'];
      clearedAt?: number;
      prepareReset?(target: number, cloud: string): Promise<void>;
      finishReset?(cleared: boolean): Promise<void>;
    },
    private key: string,
    private validate: (json: string) => boolean,
    private changed: () => void = () => {},
    private now = () => Date.now(),
    private interval = 10_000,
  ) {}
  private set(status: YaSaveStatus) {
    const changed = this.status !== status;
    this.status = status;
    if (status === 'conflict') {
      try { this.storage.setItem(this.key + ':ya-conflict', '1'); } catch { /* fail closed in memory */ }
    }
    if (changed) this.changed();
  }
  private put(key: string, value: string) {
    this.storage.setItem(key, value);
    if (this.storage.getItem(key) !== value) throw Error('Local write not verified');
  }
  private async install(raw: string) {
    if (this.storage.install) await this.storage.install(raw);
    else this.put(this.key,raw);
  }

  private async settleReset(remote: YaSnapshot) {
    const intent = this.storage.pendingReset;
    if (!intent) return;
    const cleared = remote.save === null && remote.savedAt === intent.target;
    if (cleared) {
      this.storage.removeItem(this.key + ':ya-journal');
      this.storage.removeItem(this.key + ':ya-conflict');
    } else if (!same(remote,JSON.parse(intent.cloud))) {
      this.storage.setItem(this.key + ':ya-conflict','1');
    }
    await this.storage.finishReset!(cleared);
  }

  private writeJournal(local: string, base: YaSnapshot) {
    this.put(this.key + ':ya-journal', JSON.stringify({ local, base } satisfies Journal));
  }
  private getJournal(local: string): Journal | undefined {
    try {
      const j: Journal = JSON.parse(this.storage.getItem(this.key + ':ya-journal') || 'null');
      if (j?.local === local && j.base && Number.isSafeInteger(j.base.savedAt) &&
          (typeof j.base.save === 'string' || j.base.save === null)) return j;
    } catch { /* legacy or interrupted local write */ }
    return undefined;
  }
  private envelope: Record<string,unknown> = {};
  async read(priority = false): Promise<YaSnapshot> {
    const ticket = countRequest(this.player,'get',this.now(),priority || this.resetting);
    if (ticket) await ticket;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let data: Record<string, unknown>;
    try {
      data = await Promise.race([
        this.player.getData(),
        new Promise<never>((_, reject) => { timer = setTimeout(() => reject(Error('Cloud read timeout')), 8000); }),
      ]);
    } finally { clearTimeout(timer); }
    this.envelope = {...data};
    const at = data.savedAt === undefined ? 0 : data.savedAt;
    if (!Number.isSafeInteger(at) || (at as number) < 0) throw Error('Invalid cloud timestamp');
    if (data.save === null || data.save === undefined) {
      if (data.save === undefined && at !== 0) throw Error('Incomplete cloud metadata');
      return { save: null, savedAt: at as number };
    }
    if (typeof data.save !== 'string' || !data.save || !at) throw Error('Invalid cloud save');
    const json = decode(data.save);
    if (!json || !this.validate(json)) throw Error('Invalid cloud city');
    vkProgress(json);
    return { save: data.save, savedAt: at as number };
  }
  /** Сохраняем неподтверждённую копию и не пишем в неизвестное облако. */
  async start(): Promise<string | null> {
    try {
      const remote = await this.read(true);
      await this.settleReset(remote);
      const raw = this.storage.getItem(this.key);
      const local = raw && this.validate(raw) ? raw : null;
      if (raw !== null && !local) {
        // Neither the normal download path nor an empty SDK response may replace this slot.
        if (remote.save) this.recoverable = remote;
        return null;
      }
      // A delayed pre-reset SDK response must not silently resurrect a city.
      if (!local && this.storage.clearedAt !== undefined &&
          (remote.save !== null || remote.savedAt !== this.storage.clearedAt)) {
        if (remote.save) this.recoverable = remote;
        this.set('conflict');
        return null;
      }
      const packed = local ? encode(local) : null;
      const journal = packed ? this.getJournal(packed) : undefined;
      this.base = remote;
      // Never lower the confirmed revision, even when a cached response has identical bytes.
      if (journal && remote.savedAt < journal.base.savedAt) {
        this.set('conflict');
        return local;
      }
      if (packed === remote.save) {
        if (packed) this.writeJournal(packed, remote);
        this.storage.removeItem(this.key + ':ya-conflict');
        this.set(packed ? 'saved' : 'ready');
        return local;
      }
      if (this.storage.getItem(this.key + ':ya-conflict')) {
        if (!local && remote.save) this.recoverable = remote;
        this.set('conflict');
        return local;
      }
      const cloudJson = remote.save ? decode(remote.save) : null;
      // Локальная незаписанная работа допустима только если известная база не изменилась.
      if (local && journal && same(journal.base, remote) &&
          (!cloudJson || progresses(local, cloudJson))) {
        this.set('ready');
        return local;
      }
      // A later timestamp alone cannot distinguish a descendant from a sibling
      // written concurrently. Always compare divergent existing cities explicitly.
      if (!local) {
        if (cloudJson) {
          await this.install(cloudJson);
          this.writeJournal(remote.save!, remote);
        }
        this.set('saved');
        return cloudJson;
      }
      // Старое локальное сохранение при действительно пустом облаке: разрешаем миграцию.
      if (local && remote.save === null && remote.savedAt === 0 && !journal) {
        this.writeJournal(packed!, remote);
        this.set('ready');
        return local;
      }
      this.set('conflict');
      return local;
    } catch {
      // В том числе timeout/квота/битая копия. Не разрешаем запись в этой сессии.
      this.base = undefined;
      this.set('unavailable');
      return null;
    }
  }
  localChange() {
    if (this.status === 'saved') this.set('ready');
  }

  /** Состояние сначала записано в локальный ключ. Журнал привязан к точному содержимому. */
  record(json: string, urgent = false): Promise<boolean> {
    if (this.resetting || !this.base || this.status === 'conflict' || this.status === 'unavailable') return Promise.resolve(false);
    const packed = encode(json);
    try {
      if (this.storage.getItem(this.key) !== json) throw Error('Local snapshot not written');
      this.writeJournal(packed, this.base);
    } catch { this.set('failed'); return Promise.resolve(false); }
    this.pending = packed;
    this.urgentPending ||= urgent;
    if (this.inFlight) return this.inFlight.then(() => this.pending === undefined && this.status === 'saved');
    if (this.base.save === packed && !this.urgentPending && this.status === 'saved') {
      this.pending = undefined;
      this.urgentPending = false;
      this.set('saved');
      return Promise.resolve(true);
    }
    if (!this.urgentPending && this.now() - this.lastAttempt < this.interval) {
      this.set('ready');
      return Promise.resolve(false);
    }
    this.inFlight = this.drain().finally(() => { this.inFlight = undefined; });
    return this.inFlight;
  }
  private async drain(): Promise<boolean> {
    while (this.pending && !this.resetting) {
      const now = this.now();
      this.attempts = this.attempts.filter(at => now - at < 300_000);
      // Conservative per-session budget; reserve headroom for an explicit reset.
      if (this.attempts.length >= 60) { this.set('ready'); return false; }
      this.attempts.push(now);
      const packed = this.pending;
      this.urgentPending = false;
      const ok = await this.flush(packed);
      if (ok) return true;
      if (this.status !== 'ready' || !this.urgentPending) return false;
    }
    return false;
  }
  private async write(snapshot: YaSnapshot): Promise<void> {
    checkPayload(this.envelope,{...snapshot});
    const ticket = countRequest(this.player,'set',this.now(),this.resetting);
    if (ticket) await ticket;
    this.storage.assertCurrent?.();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([this.player.setData({ ...snapshot }, true), new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new YaWriteTimeout('Cloud write timeout')), 12000);
      })]);
    } finally { clearTimeout(timer); }
  }
  private async confirm(next: YaSnapshot) {
    // Detect closely spaced overwrites, including after a successful SDK response.
    // This is an observation window, never a lease on a remote version.
    if (!same(await this.read(true),next)) return false;
    await new Promise(resolve => setTimeout(resolve,450));
    return same(await this.read(true),next);
  }

  private async flush(packed: string): Promise<boolean> {
    this.lastAttempt = this.now();
    this.set('writing');
    try {
      const remote = await this.read();
      if (!this.base || !same(remote, this.base)) { this.set('conflict'); return false; }
      // An explicit save must revalidate even a byte-identical local copy.
      if (remote.save === packed) {
        if (this.pending === packed) this.pending = undefined;
        this.set(this.pending ? 'ready' : 'saved');
        return !this.pending;
      }
      const next = decode(packed);
      if (!next || !this.validate(next) || (remote.save && !progresses(next, decode(remote.save)))) {
        this.set('conflict'); return false;
      }
      const savedAt = Math.max(this.now(), remote.savedAt + 1);
      // Только flush:true: успешный Promise означает подтверждение SDK, а не постановку в очередь.
      if (!Number.isSafeInteger(savedAt)) throw Error('Invalid cloud timestamp');
      const proposed = {save: packed,savedAt};
      await this.write(proposed);
      if (!await this.confirm(proposed)) { this.set('conflict'); return false; }
      this.base = { save: packed, savedAt };
      const current = this.storage.getItem(this.key);
      if (current) this.writeJournal(encode(current), this.base);
      if (this.pending === packed) this.pending = undefined;
      this.set(this.pending ? 'ready' : 'saved');
      return !this.pending;
    } catch (error) {
      if (error instanceof YaWriteTimeout) { this.base = undefined; this.set('unavailable'); }
      else this.set('failed');
      return false;
    }
  }
  async recheck(): Promise<void> {
    if (!this.base || this.inFlight || this.resetting || this.status === 'conflict' || this.now() - this.lastCheck < 10000) return;
    this.lastCheck = this.now();
    const expected = this.base;
    try {
      const remote = await this.read();
      if (!this.inFlight && !this.resetting && this.base === expected && !same(remote, expected)) this.set('conflict');
    } catch { /* next write still preflights; never assume an unconfirmed read */ }
  }
  async reset(): Promise<boolean> {
    if (this.resetting || !this.base || this.status === 'conflict' || this.status === 'unavailable') return false;
    this.resetting = true;
    try {
      await this.inFlight;
      const remote = await this.read();
      if (!same(remote, this.base)) { this.set('conflict'); return false; }
      const current = this.storage.getItem(this.key);
      if (current !== null && !this.validate(current)) return false;
      if (current) this.put(this.key + ':ya-before-reset', current);
      const target = Math.max(this.now(),remote.savedAt + 1);
      if (!Number.isSafeInteger(target)) return false;
      this.put(this.key + ':ya-reset-cloud',JSON.stringify(remote));
      await this.storage.prepareReset?.(target,JSON.stringify(remote));
      if (!same(remote,await this.read())) { this.set('conflict'); return false; }
      const tombstone = {save:null,savedAt:target};
      await this.write(tombstone);
      if (!await this.confirm(tombstone)) { this.set('conflict'); return false; }
      this.storage.removeItem(this.key + ':ya-journal');
      this.storage.removeItem(this.key + ':ya-conflict');
      await this.storage.finishReset?.(true);
      this.set('saved');
      return true;
    } catch { this.set('failed'); return false; }
    // Даже после неясного результата сброса текущая сессия не записывает старый город.
  }
  private resolving = false;

  localSnapshot(): string | null {
    return this.storage.getItem(this.key);
  }

  localDate(json: string): number | undefined {
    const packed = encode(json);
    const journal = this.getJournal(packed);
    if (journal?.base.save === packed) return journal.base.savedAt;
    try {
      if (this.storage.getItem(this.key) === json) {
        return Number(this.storage.getItem(this.key + ':ya-local-date')) || undefined;
      }
    } catch { /* no reliable timestamp */ }
    return undefined;
  }

  installCloud(expected: YaSnapshot, current: string): Promise<boolean> {
    return this.resolveConflict('download', expected, current);
  }

  async resolveConflict(direction: 'upload' | 'download', expected: YaSnapshot, current: string,
    unchanged: () => boolean = () => true, comparedLocal?: string | null): Promise<boolean> {
    if (this.status !== 'conflict' || this.resetting || this.resolving || this.inFlight) return false;
    this.resolving = true;
    let submitted = false;
    try {
      const local = this.localSnapshot();
      if (local !== null && !this.validate(local)) return false;
      if (comparedLocal !== undefined && local !== comparedLocal && local !== current) return false;
      const fresh = await this.read();
      if (!same(fresh, expected) || !unchanged() || local !== this.storage.getItem(this.key)) return false;
      if (direction === 'upload') {
        if (!this.validate(current)) return false;
        vkProgress(current);
        // Explicit replacement may select an earlier game. Preserve the displaced cloud envelope.
        this.put(this.key + ':ya-before-upload', JSON.stringify(fresh));
        await this.install(current);
        const savedAt = Math.max(this.now(), fresh.savedAt + 1, (this.base?.savedAt ?? 0) + 1);
        if (!Number.isSafeInteger(savedAt)) return false;
        const next = { save: encode(current), savedAt };
        submitted = true;
        await this.write(next);
        if (!await this.confirm(next) || !unchanged() || this.storage.getItem(this.key) !== current) return false;
        this.writeJournal(next.save, next);
        this.storage.removeItem(this.key + ':ya-conflict');
        this.base = next;
        this.pending = undefined;
        this.urgentPending = false;
        this.set('saved');
      } else {
        if (!fresh.save) return false;
        this.put(this.key + ':ya-before-load', current);
        this.writeJournal(fresh.save, fresh);
        await this.install(decode(fresh.save));
        this.storage.removeItem(this.key + ':ya-conflict');
        this.resetting = true;
      }
      return true;
    } catch {
      // A submitted write may still arrive. Do not retry against an unknown base.
      if (submitted) { this.base = undefined; this.set('unavailable'); }
      return false;
    } finally { this.resolving = false; }
  }
}
