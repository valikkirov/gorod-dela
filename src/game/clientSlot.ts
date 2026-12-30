import { L } from '../sim/i18n';
import { YaLedger, type Head } from './yaLedger';
import { exclusive, showReload } from './saveSlot';
import { SAVE_KEY, SAVE_NS } from './vkQa';
import { vkProgress } from './vkProgress';
import { restoreYandex as restoreCity } from './saveRecovery';

type Store = Pick<Storage,'getItem'|'setItem'|'removeItem'> & { keys?(): string[] };
type Copy = { raw: string | null; at: number; day: number; revision: string };

// Browser slots compare and replace the entire checkpoint in one strict transaction.
// localStorage is only a compatibility mirror. Injected memory stores run synchronously.
export class ClientSlot {
  private ledger?: YaLedger;
  private pending?: Promise<void>;
  private record: string | null = null;
  private copy?: Copy;
  private stopped = false;
  private held = false;
  private sameAccount = () => true;
  private readonly head: string;
  private readonly stamp: string;
  private readonly day: string;

  constructor(readonly key: string, private store: Store, private warn = showReload, private lock = exclusive, private persistent = false, readonly logical = key) {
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

  async offerLegacy() {
    if (this.logical === this.key || this.copy?.raw !== null || this.store.getItem(this.key + ':legacy-decision')) return;
    const source = () => {
      const old = this.store.getItem(this.logical + ':committed-v1');
      return old ? this.decode(old).raw : this.store.getItem(this.logical);
    };
    const raw = source();
    if (!raw || !restoreCity(raw)) return;
    const claim = await YaLedger.open(this.logical,'gorod-dela-owners');
    const owner = await claim.transact(h => h ?? {raw:null,revision:null,date:null});
    if (owner.revision && owner.revision !== this.key) return;
    if (!window.confirm(L("Найдена старая игра без имени владельца. Подтвердите, что это ваша игра и вы хотите перенести её в текущий профиль. Отмена оставит исходную копию без изменений."))) {
      this.put(this.key + ':legacy-decision','declined');
      return;
    }
    await claim.transact(h => {
      this.assertCurrent();
      if (source() !== raw || (h?.revision && h.revision !== this.key)) throw Error('Legacy owner changed');
      return {raw:null,revision:this.key,date:null};
    });
    await this.commit(raw);
    this.put(this.key + ':legacy-decision','accepted');
  }

  private entry(c: Copy): Head {
    return {raw:c.raw, revision:c.revision, date:c.at ? String(c.at) : null};
  }

  private check(head?: Head) {
    this.assertCurrent();
    const base = this.entry(this.copy!);
    if (!head || head.revision !== base.revision || head.raw !== base.raw || head.date !== base.date)
      throw Error('Stale transaction');
    return head;
  }

  private async load() {
    if (this.persistent) {
      this.ledger = await YaLedger.open(this.key,'gorod-dela-client');
      const current = await this.ledger.transact(head => {
        if (!this.sameAccount()) throw Error('Owner changed');
        if (head) return head;
        const cached = this.store.getItem(this.head);
        if (cached) return this.entry(this.decode(cached));
        const raw = this.store.getItem(this.key);
        if (raw !== null && !restoreCity(raw)) throw Error('Invalid city');
        const at = Number(this.store.getItem(this.stamp));
        return {raw, revision:crypto.randomUUID(),date:raw && Number.isSafeInteger(at) && at>0 ? String(at) : null};
      });
      const encoded = JSON.stringify({raw:current.raw,day:current.raw ? vkProgress(current.raw).day : 0,
        revision:current.revision,at:Number(current.date)});
      this.decode(encoded);
      if (this.store.getItem(this.head) !== encoded) this.put(this.head,encoded);
    }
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
    const c = this.decode(this.record);
    if (raw !== c.raw && raw !== null) {
      // Preserve a divergent legacy write or interrupted transaction before repair.
      this.put(this.key + ':displaced:' + crypto.randomUUID(),raw);
    }
    if (raw !== c.raw || this.store.getItem(this.stamp) !== (c.at ? String(c.at) : null) ||
        this.store.getItem(this.day) !== (c.day ? String(c.day) : null)) this.mirror(c);
    this.copy = c;
    await this.recoverClose(c);
  }

  private decode(encoded: string) {
    const c: Copy = JSON.parse(encoded);
    if (!c || !c.revision || !Number.isSafeInteger(c.at) || c.at < 0 ||
        (c.raw === null ? c.day !== 0 || c.at !== 0 :
          typeof c.raw !== 'string' || !restoreCity(c.raw) || vkProgress(c.raw).day !== c.day)) {
      throw Error('Invalid committed city');
    }
    return c;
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

  private async recoverClose(c: Copy) {
    const proposals = new Map<string,string[]>();
    const prefix = this.key + ':closing:';
    for (const k of this.store.keys?.() ?? []) {
      if (!k.startsWith(prefix)) continue;
      const value = this.store.getItem(k);
      if (value === null) continue;
      let pending;
      try {
        pending = JSON.parse(value);
        if (typeof pending?.revision !== 'string' || !pending.revision ||
            typeof pending.raw !== 'string' || !restoreCity(pending.raw)) throw Error('Invalid close proposal');
      } catch {
        // A damaged proposal cannot invalidate the verified checkpoint.
        // Keep the original if quarantine is full or either value changes.
        const archive = this.key + ':invalid-close:' + k.slice(prefix.length);
        try {
          if (this.store.getItem(archive) === null) this.put(archive,value);
          if (this.store.getItem(archive) === value && this.store.getItem(k) === value)
            this.store.removeItem(k);
        } catch { /* retry quarantine on the next launch */ }
        continue;
      }
      if (pending.revision !== c.revision) {
        this.store.removeItem(k);
        continue;
      }
      proposals.set(pending.raw,[...(proposals.get(pending.raw) ?? []),k]);
    }
    if (proposals.size === 1) {
      const [raw,keys] = [...proposals][0];
      await this.commit(raw);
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
    const write = () => {
      this.mirror(next);
      this.put(this.head,encoded);
    };
    const rollback = () => {
      this.put(this.key,old.raw);
      this.put(this.stamp,stamp);
      this.put(this.day,day);
      this.put(this.head,this.record);
    };
    const accept = () => {
      this.copy = next;
      this.record = encoded;
    };
    if (!this.ledger) {
      try { write(); accept(); }
      catch (error) { if (this.store.getItem(this.head) === this.record) rollback(); throw error; }
      return;
    }
    if (this.pending) throw Error('Concurrent commit');
    // Reserve the mirror's growth without exposing a speculative city. JSON
    // whitespace keeps the old checkpoint readable even if the tab dies here.
    const previous = this.record!;
    const growth = (next.raw?.length ?? 0) - (old.raw?.length ?? 0);
    const reserved = previous.padEnd(encoded.length + Math.max(0,growth) + 32);
    let attempted = false;
    return this.pending = this.ledger.transact(current => {
      this.check(current);
      attempted = true;
      this.put(this.head,reserved);
      return this.entry(next);
    }).then(() => {
      // Only IDB complete confirms this revision. A failed mirror must stop
      // upload and be repaired from IDB on reload, never undo the commit.
      if (this.stopped || !this.sameAccount() || this.store.getItem(this.head) !== reserved ||
          this.store.getItem(this.key) !== old.raw) throw Error('Mirror changed during commit');
      this.put(this.head,encoded);
      try {
        this.put(this.stamp,next.at ? String(next.at) : null);
        this.put(this.day,next.day ? String(next.day) : null);
        this.put(this.key,next.raw);
      } catch (error) {
        // Keep legacy metadata paired with the old payload where possible.
        if (this.store.getItem(this.key) === old.raw) {
          this.put(this.stamp,stamp);
          this.put(this.day,day);
        }
        throw error;
      }
      accept();
    }, error => {
      if (attempted && reserved !== previous && this.store.getItem(this.head) === reserved)
        this.put(this.head,previous);
      throw error;
    }).catch(error => {
      this.stop();
      this.warn();
      throw error;
    }).finally(() => { this.pending = undefined; });
  }

  async run(work: () => boolean | Promise<boolean>): Promise<boolean> {
    if (this.stopped) return false;
    try {
      return await this.lock('gorod-dela:exclusive:' + this.key, async () => {
        if (this.stopped) return false;
        this.held = true;
        try {
          if (!this.copy) await this.load();
          else if (this.ledger) await this.ledger.transact(head => this.check(head));
          this.assertCurrent();
          const ok = await work();
          await this.pending;
          return ok;
        } finally { this.held = false; }
      });
    } catch {
      if (!this.stopped) { this.stop(); this.warn(); }
      return false;
    }
  }
}

export let client: ClientSlot | undefined;
export function openClient(key: string, logical = key) {
  client = new ClientSlot(key, {
    keys: () => Object.keys(localStorage),
    getItem: k => localStorage.getItem(k),
    setItem: (k,v) => localStorage.setItem(k,v),
    removeItem: k => localStorage.removeItem(k),
  },showReload,exclusive,true,logical);
  return client;
}
