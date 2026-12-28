import { compressToBase64, decompressFromBase64 } from 'lz-string';
import type { accountCloud } from './account';
import type { ClientSlot } from './clientSlot';
import { restoreYandex as restoreCity } from './saveRecovery';
import { vkProgress } from './vkProgress';

type Remote = { save: string; savedAt: number; day: number } | null;
const same = (a: Remote, b: Remote) => a?.save === b?.save && a?.day === b?.day && a?.savedAt === b?.savedAt;

// The server accepts last-writer-wins updates. Refuse an upload if the exact
// snapshot read at startup (or last verified after a PUT) has changed.
export class WebReplica {
  private base?: Remote;
  private readonly journal: string;
  constructor(private slot: ClientSlot, private api: ReturnType<typeof accountCloud>) {
    this.journal = slot.key + ':web-confirmed';
  }

  confirmed() {
    return !!this.base && !!this.slot.baseline && this.base.save === compressToBase64(this.slot.baseline);
  }

  private async read(): Promise<Remote> {
    const data = await this.api.read();
    if (data === null) return null;
    if (typeof data?.save !== 'string' || !Number.isSafeInteger(data.savedAt) || data.savedAt <= 0)
      throw Error('Invalid cloud metadata');
    const raw = decompressFromBase64(data.save);
    if (!raw || !restoreCity(raw)) throw Error('Invalid cloud city');
    const day = vkProgress(raw).day;
    if (data.day && day !== data.day) throw Error('Invalid cloud day');
    return {save:data.save, savedAt:data.savedAt, day};
  }

  private remember(remote: Remote) {
    this.slot.assertCurrent();
    const record = JSON.stringify(remote);
    localStorage.setItem(this.journal,record);
    if (localStorage.getItem(this.journal) !== record) throw Error('Unverified sync journal');
    this.base = remote;
  }

  async start() {
    const remote = await this.read();
    this.slot.assertCurrent();
    const local = this.slot.baseline;
    const journal = localStorage.getItem(this.journal);
    const previous: Remote = journal ? JSON.parse(journal) : null;
    if (!remote) {
      // Deletion on a second device must not resurrect the old city.
      if (!previous || !local) this.remember(null);
      return;
    }
    const raw = decompressFromBase64(remote.save);
    if (local && local !== raw) {
      const a = vkProgress(local), b = vkProgress(raw);
      if (a.seed !== b.seed || a.runId !== b.runId) return;
      if (same(previous,remote) && a.time >= b.time) {
        this.base = remote;
        return;
      }
      // Never resolve two modified copies by comparing wall clocks.
      if (!previous || previous.save !== compressToBase64(local) ||
          remote.savedAt <= previous.savedAt || b.time <= a.time) return;
      const backup = this.slot.key + ':before-web-load';
      localStorage.setItem(backup,local);
      if (localStorage.getItem(backup) !== local) throw Error('Backup failed');
    }
    await this.slot.commit(raw,remote.savedAt);
    this.remember(remote);
  }

  async sync(raw: string | null, urgent: boolean) {
    if (this.base === undefined) return false;
    try {
      const before = await this.read();
      this.slot.assertCurrent();
      if (!same(this.base,before) || this.slot.baseline !== raw) throw Error('Cloud conflict');
      const next = raw === null ? null : {
        save: compressToBase64(raw), day: vkProgress(raw).day,
        savedAt: Math.max(this.slot.at,(before?.savedAt ?? 0)+1),
      };
      if (next?.save === before?.save) return true;
      if (before && raw) {
        const a = vkProgress(raw), b = vkProgress(decompressFromBase64(before.save));
        if (a.runId !== b.runId || a.seed !== b.seed || a.time < b.time) throw Error('Different game');
      }
      if (next && !Number.isSafeInteger(next.savedAt)) throw Error('Invalid timestamp');
      await this.api.write(next,urgent);
      if (!same(await this.read(),next)) throw Error('Unverified cloud write');
      this.remember(next);
      return true;
    } catch {
      this.base = undefined;
      return false;
    }
  }
}
