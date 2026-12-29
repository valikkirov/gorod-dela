import { getLang } from '../sim/i18n';
import { appendBackups, restoreYandex } from './saveRecovery';
import { saveSlot } from './saveSlot';
import { YaLedger, type CityRecord } from './yaLedger';

// Neither an old timestamp nor a matching run ID proves ownership.
// These bytes are only a filter for backups already available to this player.
export function closedCity(value: string | null, head: CityRecord): string | undefined {
  if (!value) return;
  try {
    const candidate = JSON.parse(value);
    const base = candidate?.base;
    if (!base || base.raw !== head.raw || base.revision !== head.revision || base.date !== head.date) return;
    if (candidate.draft !== undefined && typeof candidate.draft !== 'boolean') return;
    if (typeof candidate.raw === 'string' && candidate.raw !== head.raw && restoreYandex(candidate.raw)) {
      return candidate.raw;
    }
  } catch { /* A damaged proposal cannot block the verified city. */ }
}

async function legacyCopies(ledger: YaLedger, legacy: string) {
  const row = await ledger.read();
  const mirror = localStorage.getItem(legacy);
  const copies = new Set([row?.raw, row?.reset?.backup?.raw, mirror].filter((v): v is string => typeof v === 'string'));
  if (row?.reset || row?.clearedAt !== undefined) return copies;
  const head = row ?? { raw: mirror, revision: localStorage.getItem(legacy + ':ya-revision'),
    date: localStorage.getItem(legacy + ':ya-local-date') };

  // FIX-009 holds a lock named after each live draft. Do not wait behind
  // a running game. A closed document's records remain read-only here.
  const prefix = legacy + ':ya-close:';
  for (const name of Object.keys(localStorage).filter(k => k.startsWith(prefix)).sort()) {
    await navigator.locks.request(name, { ifAvailable: true }, lock => {
      if (!lock) return;
      const raw = closedCity(localStorage.getItem(name), head);
      if (raw) copies.add(raw);
    });
  }
  return copies;
}

export async function separateLegacy(legacy: string, key: string, restored: boolean,
  check: () => Promise<unknown>, ready: () => void) {
  const ledger = await YaLedger.open(legacy);
  const read = () => legacyCopies(ledger, legacy);
  const copies = await read();
  const slot = saveSlot(key);
  const current = slot.baseline ?? null;
  if (!copies.size || (restored && copies.size === 1 && current !== null && copies.has(current))) return;

  // Acknowledgement is profile-specific and changes when the old city changes.
  // Never persist another profile's raw data in the acknowledgement.
  const notice = key + ':ya-legacy-notice';
  const signature = JSON.stringify([...copies]);
  const digest = crypto.subtle && await crypto.subtle.digest('SHA-256',new TextEncoder().encode(signature));
  const token = digest && Array.from(new Uint8Array(digest)).join('.');
  if (token && localStorage.getItem(notice) === token) return;

  const unchanged = async () => {
    const same = JSON.stringify([...(await read())]) === signature;
    await check();
    return same;
  };
  const en = getLang() === 'en';
  const dialog = document.createElement('dialog');
  dialog.className = 'save-recovery';
  dialog.dataset.legacyOwner = '';
  const message = document.createElement('p');
  const reload = document.createElement('button');
  reload.textContent = en ? 'Reload' : 'Перезагрузить';
  reload.onclick = () => location.reload();
  const proceed = document.createElement('button');
  proceed.textContent = restored ? (en ? 'Continue with this profile' : 'Продолжить с текущим профилем')
    : current !== null ? (en ? 'Check recovery options' : 'Перейти к восстановлению')
    : (en ? 'Start a separate game' : 'Начать отдельную игру');
  proceed.dataset.separateGame = '';
  dialog.append(message,reload,proceed);
  await check();
  if (restored) appendBackups(dialog,key,current,undefined,{copies,current:unchanged});
  const matching = dialog.querySelector('[data-backup]');
  message.textContent = en
    ? 'An earlier version left a save or unfinished changes on this device. This profile may be missing progress. '
      + (matching ? 'A backup in this profile matches it. You can restore that backup or keep your current game.'
        : 'We cannot verify its owner, so the original will stay separate. To check another account, sign in and reload.')
    : 'На устройстве остались данные прежней версии игры. В этом профиле может не хватать последних изменений. '
      + (matching ? 'В этом профиле есть такая же резервная копия. Можно восстановить её или продолжить текущую игру.'
        : 'Владелец не подтверждён, поэтому оригинал останется отдельно. Чтобы проверить другой аккаунт, войдите в него и перезагрузите игру.');
  dialog.oncancel = event => event.preventDefault();
  document.body.append(dialog);
  dialog.showModal();
  ready();
  await new Promise<void>(resolve => { proceed.onclick = () => resolve(); });
  for (const button of dialog.querySelectorAll('button')) button.disabled = true;
  dialog.remove();
  // Do not hold Web Locks while waiting for a person to choose.
  const ok = await slot.run(async () => {
    if (!await unchanged()) return false;
    if (token) {
      try { localStorage.setItem(notice,token); } catch { /* show the notice again next time */ }
    }
    return true;
  });
  if (!ok) throw Error('Legacy save or profile changed');
}
