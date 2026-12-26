import { L } from '../sim/i18n';

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
type Lock = (name: string, work: () => Promise<boolean>) => Promise<boolean>;

export const exclusive: Lock = (name, work) => navigator.locks.request(name, { mode: 'exclusive', signal: AbortSignal.timeout(30000) }, work);

// A slot belongs to one document. Never adopt another document's baseline after opening.
// Web Locks serialize cooperating writers, including the read/check/write around SDK calls.
export class SaveSlot {
  private expected?: { raw: string | null; revision: string | null };
  private held = false;
  private stopped = false;
  private readonly revisionKey: string;
  private readonly dateKey: string;

  constructor(readonly key: string, private store: Store, private warn: () => void, private lock: Lock = exclusive) {
    this.revisionKey = key + ':ya-revision';
    this.dateKey = key + ':ya-local-date';
  }

  get baseline() { return this.expected?.raw; }
  get active() { return this.held && !this.stopped; }
  stop() { this.stopped = true; }

  private block(): false {
    if (!this.stopped) {
      this.stop();
      this.warn();
    }
    return false;
  }

  assertCurrent(): void {
    const base = this.expected;
    if (!this.active || !base || this.store.getItem(this.key) !== base.raw ||
        this.store.getItem(this.revisionKey) !== base.revision) {
      this.block();
      throw Error('Save session is no longer current');
    }
  }

  open(work: () => Promise<boolean>): Promise<boolean> {
    return this.locked(async () => {
      if (this.expected) return this.block();
      this.expected = { raw: this.store.getItem(this.key), revision: this.store.getItem(this.revisionKey) };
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
        this.held = true;
        try {
          if (!opening) this.assertCurrent();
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

  private change(key: string, next: string | null) {
    this.assertCurrent();
    if (key !== this.key) return this.put(key, next);
    const base = this.expected!;
    if (next === base.raw) return;
    const previous = base.raw;
    const date = this.store.getItem(this.dateKey);
    // Fence even an A -> B -> A transition or a reset to an empty slot.
    // Install the fence first, so an interrupted write cannot resurrect an old writer.
    const revision = crypto.randomUUID();
    this.put(this.revisionKey, revision);
    base.revision = revision;
    this.assertCurrent();
    this.put(key, next);
    base.raw = next;
    try {
      this.put(this.dateKey, next === null ? null : String(Date.now()));
    } catch (error) {
      // A refused metadata update must not leave the new city labelled with an old date.
      this.assertCurrent();
      this.put(key, previous);
      base.raw = previous;
      if (this.store.getItem(this.dateKey) !== date) this.put(this.dateKey, date);
      throw error;
    }
  }
}

export function showReload() {
  if (document.querySelector('[data-save-blocked]')) return;
  const dialog = document.createElement('dialog');
  dialog.className = 'save-recovery';
  dialog.dataset.saveBlocked = '';
  const message = document.createElement('p');
  message.textContent = L('Запись остановлена. Другая вкладка изменила игру или браузер не может безопасно сохранить данные. Изменения этой вкладки могут быть потеряны.');
  const reload = document.createElement('button');
  reload.textContent = L('Загрузить актуальное сохранение');
  reload.onclick = () => location.reload();
  dialog.append(message, reload);
  dialog.oncancel = event => event.preventDefault();
  document.body.append(dialog);
  dialog.showModal();
}

const slots = new Map<string, SaveSlot>();
export function saveSlot(key: string): SaveSlot {
  let slot = slots.get(key);
  if (!slot) {
    // Defer accessing localStorage: even its getter may throw in an embedded browser.
    slot = new SaveSlot(key, {
      getItem: k => localStorage.getItem(k),
      setItem: (k,v) => localStorage.setItem(k,v),
      removeItem: k => localStorage.removeItem(k),
    }, showReload);
    slots.set(key, slot);
  }
  return slot;
}
