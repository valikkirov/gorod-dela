import { exclusive, showReload } from './saveSlot';
import { SAVE_KEY, SAVE_NS } from './vkQa';
import { vkProgress } from './vkProgress';
import { restoreYandex as restoreCity } from './saveRecovery';

type Store = Pick<Storage,'getItem'|'setItem'|'removeItem'> & { keys?(): string[] };
type Copy = { raw: string | null; at: number; day: number; revision: string };

// The original keys remain readable by older clients. The commit point is one
// setItem of the full record, which older builds cannot accidentally replace.
export class ClientSlot {
  private record: string | null = null;
  private copy?: Copy;
  private stopped = false;
  private held = false;
  private sameAccount = () => true;
  private readonly head: string;
  private readonly stamp: string;
  private readonly day: string;

  constructor(readonly key: string, private store: Store, private warn = showReload, private lock = exclusive) {
    this.head = key + ':committed-v1';
    const prefix = key === SAVE_KEY ? SAVE_NS : key;
    this.stamp = prefix + ':savedAt';
    this.day = prefix + ':savedDay';
  }

  get baseline() { return this.copy?.raw; }
  get at() { return this.copy?.at ?? 0; }
  bindAccount(check: () => boolean) { this.sameAccount = check; }
  stop() { this.stopped = true; }

  private put(k: string, v: string | null) {
    if (v === null) this.store.removeItem(k);
    else this.store.setItem(k,v);
    if (this.store.getItem(k) !== v) throw Error('Storage verification failed');
  }

  private mirror(c: Copy) {
    this.put(this.key,c.raw);
    this.put(this.stamp,c.at ? String(c.at) : null);
    this.put(this.day,c.day ? String(c.day) : null);
  }

  private load() {
    this.record = this.store.getItem(this.head);
    const raw = this.store.getItem(this.key);
    if (this.record === null) {
      if (raw !== null && !restoreCity(raw)) throw Error('Invalid legacy city');
      const at = Number(this.store.getItem(this.stamp));
      this.copy = {raw, day: raw ? vkProgress(raw).day : 0,
        at: raw && Number.isSafeInteger(at) && at > 0 ? at : 0, revision: crypto.randomUUID()};
      const first = JSON.stringify(this.copy);
      this.put(this.head,first);
      this.record = first;
      return;
    }
    const c: Copy = JSON.parse(this.record);
    if (!c || !c.revision || !Number.isSafeInteger(c.at) || c.at < 0 ||
        (c.raw === null ? c.day !== 0 || c.at !== 0 :
          typeof c.raw !== 'string' || !restoreCity(c.raw) || vkProgress(c.raw).day !== c.day)) {
      throw Error('Invalid committed city');
    }
    if (raw !== c.raw && raw !== null) {
      // Preserve a divergent legacy write or interrupted transaction before repair.
      this.put(this.key + ':displaced:' + crypto.randomUUID(),raw);
    }
    if (raw !== c.raw || this.store.getItem(this.stamp) !== (c.at ? String(c.at) : null) ||
        this.store.getItem(this.day) !== (c.day ? String(c.day) : null)) this.mirror(c);
    this.copy = c;
    this.recoverClose(c);
  }

  // A real pagehide may destroy the document before Web Locks schedules its
  // callback. Leave an isolated proposal, never a write to the shared city.
  stageClose(raw: string) {
    if (this.held || !this.copy || this.stopped || raw === this.copy.raw || !this.sameAccount()) return;
    const key = this.key + ':closing:' + crypto.randomUUID();
    try {
      if (this.store.getItem(this.head) !== this.record || this.store.getItem(this.key) !== this.copy.raw) return;
      this.put(key,JSON.stringify({revision:this.copy.revision,raw}));
      return () => this.store.removeItem(key);
    } catch { return; } // the normal locked save is still attempted
  }

  private recoverClose(c: Copy) {
    const proposals = new Map<string,string[]>();
    for (const k of this.store.keys?.() ?? []) {
      if (!k.startsWith(this.key + ':closing:')) continue;
      const value = this.store.getItem(k);
      if (!value) continue;
      const pending = JSON.parse(value);
      if (pending.revision !== c.revision) {
        this.store.removeItem(k);
        continue;
      }
      if (typeof pending.raw !== 'string' || !restoreCity(pending.raw)) throw Error('Invalid close proposal');
      proposals.set(pending.raw,[...(proposals.get(pending.raw) ?? []),k]);
    }
    if (proposals.size === 1) {
      const [raw,keys] = [...proposals][0];
      this.commit(raw);
      for (const k of keys) this.store.removeItem(k);
    }
    // Never choose between concurrent unconfirmed edits by timestamp.
  }

  assertCurrent() {
    if (this.stopped || !this.held || !this.sameAccount() || !this.copy || this.store.getItem(this.head) !== this.record ||
        this.store.getItem(this.key) !== this.copy.raw) throw Error('Stale save session');
  }

  commit(raw: string | null, at = Date.now()) {
    this.assertCurrent();
    const old = this.copy!;
    if (raw === old.raw) return;
    if (raw !== null && !restoreCity(raw)) throw Error('Invalid city');
    const next: Copy = {raw, day: raw ? vkProgress(raw).day : 0, revision: crypto.randomUUID(),
      at: raw === null ? 0 : at};
    if (!Number.isSafeInteger(next.at) || next.at < 0) throw Error('Invalid date');
    const encoded = JSON.stringify(next);
    const stamp = this.store.getItem(this.stamp), day = this.store.getItem(this.day);
    try {
      this.mirror(next);
      this.put(this.head,encoded);
    } catch (error) {
      // If the final read failed, check the commit point before rolling back.
      // An interrupted repair is repeated from the authoritative record at startup.
      if (this.store.getItem(this.head) === this.record) {
        this.put(this.key,old.raw);
        this.put(this.stamp,stamp);
        this.put(this.day,day);
      }
      throw error;
    }
    this.copy = next;
    this.record = encoded;
  }

  async run(work: () => boolean | Promise<boolean>): Promise<boolean> {
    if (this.stopped) return false;
    try {
      return await this.lock('gorod-dela:exclusive:' + this.key, async () => {
        if (this.stopped) return false;
        this.held = true;
        try {
          if (!this.copy) this.load();
          this.assertCurrent();
          return await work();
        } finally { this.held = false; }
      });
    } catch {
      if (!this.stopped) { this.stop(); this.warn(); }
      return false;
    }
  }
}

export let client: ClientSlot | undefined;
export function openClient(key: string) {
  client = new ClientSlot(key, {
    keys: () => Object.keys(localStorage),
    getItem: k => localStorage.getItem(k),
    setItem: (k,v) => localStorage.setItem(k,v),
    removeItem: k => localStorage.removeItem(k),
  });
  return client;
}
