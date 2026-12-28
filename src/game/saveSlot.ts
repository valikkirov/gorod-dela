import { YaLedger, tuple, type CityRecord, type Head } from './yaLedger';
import { L } from '../sim/i18n';

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
type Lock = (name: string, work: () => Promise<boolean>) => Promise<boolean>;

export const exclusive: Lock = (name, work) => navigator.locks.request(name, { mode: 'exclusive', signal: AbortSignal.timeout(30000) }, work);

// A slot belongs to one document. Never adopt another document's baseline after opening.
// Web Locks serialize cooperating writers, including the read/check/write around SDK calls.
export class SaveSlot {
  private expected?: Head;
  private ledger?: YaLedger;
  private migrated?: {source: Head; normalized: string};
  private held = false;
  private stopped = false;
  private readonly revisionKey: string;
  private readonly dateKey: string;

  constructor(readonly key: string, private store: Store, private warn: (reset?: boolean) => void, private lock: Lock = exclusive, private database = false) {
    this.revisionKey = key + ':ya-revision';
    this.dateKey = key + ':ya-local-date';
  }

  private verifyOwner?: () => Promise<unknown>;
  bindOwner(check: () => Promise<unknown>) { this.verifyOwner = check; }

  get baseline() { return this.expected?.raw; }
  get active() { return this.held && !this.stopped; }
  stop() {
    this.stopped = true;
    if (this.closingKey && !this.handingOff) {
      try { this.put(this.closingKey,null); } catch { /* stale proposals cannot replace a newer head */ }
    }
    this.releaseDraft?.();
  }

  private block(): false {
    if (!this.stopped) {
      this.stop();
      this.warn(!!this.pendingReset);
    }
    return false;
  }

  // FIX-005 autowrites the result of restoring a legacy city (for example,
  // missing default finishes). Accept only that precise serialization of this
  // very first checkpoint, never a matching clock, price or subset of fields.
  rememberMigration(normalized: string) {
    const source = this.expected;
    if (this.active && this.ledger && source?.raw && !source.revision && normalized !== source.raw) {
      this.migrated = {source,normalized};
    }
  }

  private matchesMirror(base: Head) {
    const raw = this.store.getItem(this.key);
    return this.store.getItem(this.revisionKey) === base.revision &&
      (raw === base.raw || (this.migrated?.source === base && raw === this.migrated.normalized));
  }

  assertCurrent(): void {
    const base = this.expected;
    if (!this.active || !base || !this.matchesMirror(base)) {
      this.block();
      throw Error('Save session is no longer current');
    }
  }

  open(work: () => Promise<boolean>): Promise<boolean> {
    return this.locked(async () => {
      if (this.expected) return this.block();
      await this.load();
      return work();
    }, true);
  }

  run(work: () => boolean | Promise<boolean>): Promise<boolean> {
    return this.locked(work, false);
  }

  private async locked(work: () => boolean | Promise<boolean>, opening: boolean): Promise<boolean> {
    if (this.stopped) return false;
    try {
      return await this.lock('gorod-dela:exclusive:' + this.key, async () => {
        if (this.stopped) return false;
        if (this.verifyOwner) await this.verifyOwner();
        if (this.stopped) return false;
        this.held = true;
        try {
          if (!opening) {
            if (this.ledger) await this.ledger.transact(row => this.verify(row));
            this.assertCurrent();
          }
          return await work();
        } finally { this.held = false; }
      });
    } catch { return this.block(); }
  }

  getItem(key: string) { return this.store.getItem(key); }
  setItem(key: string, value: string) { this.change(key, value); }
  removeItem(key: string) { this.change(key, null); }

  private put(key: string, value: string | null) {
    if (value === null) this.store.removeItem(key);
    else this.store.setItem(key, value);
    if (this.store.getItem(key) !== value) throw Error('Storage write not verified');
  }

  private snapshot(): CityRecord {
    return {raw:this.store.getItem(this.key), revision:this.store.getItem(this.revisionKey),
      date:this.store.getItem(this.dateKey)};
  }

  private mirror(row: CityRecord) {
    for (const [key,value] of [[this.revisionKey,row.revision],[this.key,row.raw],[this.dateKey,row.date]] as const) {
      if (this.store.getItem(key) !== value) this.put(key,value);
    }
  }

  private verify(head?: Head): Head {
    if (!head || JSON.stringify(head) !== JSON.stringify(this.expected)) throw Error('Stale checkpoint');
    return head;
  }

  private async load() {
    const legacy = this.snapshot();
    if (this.database) this.ledger = await YaLedger.open(this.key);
    const head = this.ledger ? await this.ledger.transact(row => row ?? legacy) : legacy;
    this.expected = head;
    if (legacy.raw !== null && legacy.raw !== head.raw) {
      // Bounded, separate from damaged-save backups and the reset journal.
      this.put(this.key + ':ya-displaced',legacy.raw);
    }
    this.mirror(head);
  }

  get previous() { return this.expected?.previous?.raw; }
  get clearedAt() { return this.expected?.clearedAt; }
  get pendingReset() { return this.expected?.reset; }

  // A trusted close may destroy the document before an async lock is granted.
  // Never publish this tentative snapshot directly into the shared save.
  private closingKey?: string;
  private saving = false;
  get writing() { return this.saving; }
  private setWriting(value: boolean) {
    this.saving = value;
    if (this.database) window.dispatchEvent(new Event('ya-local-change'));
  }
  private handingOff = false;
  private releaseDraft?: () => void;
  // A synchronous proposal survives termination before beforeunload. A live
  // document holds a unique lock, so another tab cannot accept its draft.
  async watchDraft() {
    if (!this.database || !navigator.locks?.query) return;
    const key = this.closingKey ??= this.key + ':ya-close:' + crypto.randomUUID();
    await new Promise<void>((ready,reject) => {
      navigator.locks.request(key, () => new Promise<void>(release => {
        this.releaseDraft = release;
        ready();
      })).catch(reject);
    });
  }
  stageClose(raw: string, draft = false) {
    if (draft && (!this.releaseDraft || this.handingOff)) return;
    if (this.stopped || !this.expected || this.pendingReset || raw === this.baseline) return;
    if (!this.matchesMirror(this.expected)) return;
    const key = this.closingKey ??= this.key + ':ya-close:' + crypto.randomUUID();
    this.put(key,JSON.stringify({base:tuple(this.expected),raw,draft}));
    if (!draft) {
      // A dying document may reject its outstanding asynchronous save.
      // Keep the verified proposal and signal the opener after staging it.
      this.handingOff = true;
      this.releaseDraft?.();
    }
  }

  async recoverClose(validate: (raw: string) => boolean) {
    if (!this.ledger || this.pendingReset) return;
    const candidates = new Map<string,string>();
    const prefix = this.key + ':ya-close:';
    const observed: string[] = [];
    for (const k of Object.keys(localStorage).filter(k => k.startsWith(prefix))) {
      let value = this.store.getItem(k);
      if (value === null) continue;
      let pending;
      try {
        pending = JSON.parse(value);
        if (!pending?.base || typeof pending.raw !== 'string' || !validate(pending.raw))
          throw Error('Invalid proposal');
      } catch {
        // A corrupt proposal has no authority over a committed checkpoint.
        // If quarantine is full, leave the bytes in place and skip them.
        try {
          const archive = this.key + ':ya-invalid-close:' + k.slice(prefix.length);
          if (this.store.getItem(archive) === null) this.put(archive,value);
          if (this.store.getItem(archive) === value && this.store.getItem(k) === value) this.put(k,null);
        } catch { /* retain original */ }
        continue;
      }
      // Opening can race beforeunload. Wait only on the sender's unique
      // handoff lock. A live tab keeps its own draft and is never preempted.
      if (pending.draft) {
        try {
          await navigator.locks.request(k,{signal:AbortSignal.timeout(1800)},()=>{});
          value = this.store.getItem(k);
          if (!value) continue;
          pending = JSON.parse(value);
          if (!pending?.base || typeof pending.raw !== 'string' || !validate(pending.raw)) continue;
        } catch { continue; }
      }
      observed.push(k);
      if (JSON.stringify(pending?.base) !== JSON.stringify(tuple(this.expected!))) {
        this.put(k,null);
      } else {
        candidates.set(pending.raw,k);
      }
    }
    if (candidates.size > 1) {
      // No pending proposal outranks the last confirmed record. Archive the
      // competing proposals together, then resume from the confirmed version.
      this.put(this.key + ':ya-close-conflicts',JSON.stringify([...candidates.keys()]));
      for (const k of observed) this.put(k,null);
      return;
    }
    for (const [raw,k] of candidates) {
      await this.install(raw);
      this.put(k,null);
    }
  }

  async prepareReset(target: number, cloud: string) {
    const backup = tuple(this.expected!);
    await this.commit({...backup,revision:crypto.randomUUID(),reset:{target,backup,cloud}});
  }

  async finishReset(cleared: boolean) {
    const pending = this.pendingReset;
    if (!pending) throw Error('Missing reset intent');
    await this.commit({raw:cleared ? null : pending.backup.raw,
      date:cleared ? null : pending.backup.date,revision:crypto.randomUUID(),previous:pending.backup,
      clearedAt:cleared ? pending.target : undefined});
  }

  async install(raw: string | null) {
    this.assertCurrent();
    if (this.pendingReset) throw Error('Reset incomplete');
    if (raw === this.baseline) return;
    await this.commit({raw,revision:crypto.randomUUID(),date:raw === null ? null : String(Date.now()),
      previous:tuple(this.expected!)});
  }

  private async commit(next: Head) {
    const old = this.expected!;
    this.setWriting(true);
    let started = false;
    const write = (head?: Head) => {
      this.verify(head);
      this.assertCurrent();
      started = true;
      this.mirror(next);
      return next;
    };
    try {
      this.expected = this.ledger ? await this.ledger.transact(write) : write(old);
    } catch (error) {
      // IDB is unchanged even if rollback itself fails. Repair on the next open.
      if (started) {
        for (let attempt = 0; attempt < 2; attempt++) {
          try { this.mirror(old); break; } catch { /* retry transient rollback failures */ }
        }
      }
      this.block();
      throw error;
    } finally { this.setWriting(false); }
  }

  private change(key: string, next: string | null) {
    this.assertCurrent();
    if (key !== this.key) return this.put(key, next);
    if (this.ledger) throw Error('City writes require an awaited transaction');
    if (next === this.baseline) return;
    const old = this.expected!;
    const row = {raw:next,revision:crypto.randomUUID(),date:next === null ? null : String(Date.now())};
    try { this.mirror(row); this.expected = row; }
    catch (error) { this.mirror(old); throw error; }
  }

}

export function showReload(reset = false) {
  if (document.querySelector('[data-save-blocked]')) return;
  const dialog = document.createElement('dialog');
  dialog.className = 'save-recovery';
  dialog.dataset.saveBlocked = '';
  const message = document.createElement('p');
  message.textContent = reset ? L('Сброс ещё не подтверждён. Подключитесь к интернету и загрузите сохранение повторно для проверки облака.') : L('Запись остановлена. Другая вкладка изменила игру или браузер не может безопасно сохранить данные. Изменения этой вкладки могут быть потеряны.');
  const reload = document.createElement('button');
  reload.textContent = L('Загрузить актуальное сохранение');
  reload.onclick = () => location.reload();
  dialog.append(message, reload);
  dialog.oncancel = event => event.preventDefault();
  document.body.append(dialog);
  dialog.showModal();
}

const slots = new Map<string, SaveSlot>();
export function saveSlot(key: string, persistent = false): SaveSlot {
  let slot = slots.get(key);
  if (!slot) {
    // Defer accessing localStorage: even its getter may throw in an embedded browser.
    slot = new SaveSlot(key, {
      getItem: k => localStorage.getItem(k),
      setItem: (k,v) => localStorage.setItem(k,v),
      removeItem: k => localStorage.removeItem(k),
    }, showReload, exclusive, persistent);
    slots.set(key, slot);
  }
  return slot;
}
