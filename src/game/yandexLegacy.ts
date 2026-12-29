import { getLang } from '../sim/i18n';
import { appendBackups } from './saveRecovery';
import { saveSlot } from './saveSlot';
import { YaLedger, type Head } from './yaLedger';

// Neither an old timestamp nor a matching run ID proves ownership.
// These bytes are only a filter for backups already available to this player.
function legacyCopies(row: Head | undefined, mirror: string | null) {
  return new Set([row?.raw, row?.reset?.backup?.raw, mirror].filter((v): v is string => typeof v === 'string'));
}

export async function separateLegacy(legacy: string, key: string, restored: boolean,
  check: () => Promise<unknown>, ready: () => void) {
  const ledger = await YaLedger.open(legacy);
  const read = async () => legacyCopies(await ledger.read(), localStorage.getItem(legacy));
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
    ? 'This device has a save from an earlier version. It may contain progress missing from this profile. '
      + (matching ? 'A backup in this profile matches it. You can restore that backup or keep your current game.'
        : 'We cannot verify its owner, so the original will stay separate. To check another account, sign in and reload.')
    : 'На устройстве есть сохранение из прежней версии. В нём может быть прогресс, которого нет в этом профиле. '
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
