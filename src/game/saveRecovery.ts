import { decompressFromBase64 } from 'lz-string';
import { formatMoney } from '../sim/economy';
import { formatClock } from '../sim/clock';
import { saveSlot } from './saveSlot';
import { City } from '../sim/city';
import { vkProgress } from './vkProgress';
import { L, getLang } from '../sim/i18n';
import type { YandexSaveSync } from './yandexSave';

// City.restore accepts legacy single venues and may silently omit invalid secondary venues.
export function restoreYandex(raw: string): City | null {
  try {
    vkProgress(raw);
    const data = JSON.parse(raw);
    const city = City.restore(data);
    if (!city || (!!data.branch !== !!city.branch) || (data.extras?.length ?? 0) !== city.extras.length) return null;
    for (const point of [data.branch, ...(data.extras ?? [])]) {
      if (point) vkProgress(JSON.stringify(point));
    }
    return city;
  } catch { return null; }
}

type Store = Pick<Storage, 'getItem' | 'setItem'>;

// A new incident must never evict a previous recovery copy, including an empty string.
function backupOriginal(store: Store, key: string, original: string | null): boolean {
  if (store.getItem(key) !== original) return false;
  if (original !== null) {
    const prefix = key + ':ya-damaged:';
    let i = 1;
    while (store.getItem(prefix + i) !== null && store.getItem(prefix + i) !== original) i++;
    const backup = prefix + i;
    store.setItem(backup, original);
    if (store.getItem(backup) !== original || store.getItem(key) !== original) return false;
  }
  return true;
}

export function replaceAfterConsent(store: Store, key: string, original: string | null, next: string): boolean {
  try {
    if (!backupOriginal(store,key,original)) return false;
    store.setItem(key, next);
    return store.getItem(key) === next;
  } catch { return false; }
}

// Called before constructing the scene or registering timer, pagehide and pause writers.
export async function awaitRecovery(key: string, sync: YandexSaveSync | undefined,
  fresh: () => string, ready: () => void): Promise<void> {
  let original: string | null | undefined;
  try { original = localStorage.getItem(key); } catch { /* retry only */ }
  if (original === null && sync?.status === 'ready') return;
  const cloud = sync?.recoveryCloud;
  const dialog = document.createElement('dialog');
  dialog.className = 'save-recovery';
  const message = document.createElement('p');
  message.textContent = original === undefined ? L('Хранилище недоступно. Запись остановлена.')
    : cloud ? L('Местное сохранение повреждено. Можно сохранить его резервную копию и загрузить игру из облака.')
    : original !== null ? L('Местное сохранение повреждено. Восстановить игру не удалось. Перед новой игрой сохраним исходные данные отдельно.')
    : L('Не удалось проверить облако. Можно повторить проверку или начать новую местную игру.');
  const retry = document.createElement('button');
  retry.textContent = L('Повторить проверку');
  retry.onclick = () => location.reload();
  dialog.append(message, retry);
  if (original !== undefined) {
    const current = original;
    const accept = document.createElement('button');
    accept.dataset.recover = cloud ? 'cloud' : 'new';
    accept.textContent = cloud ? L('Сохранить копию и восстановить') : L('Начать новую игру');
    accept.onclick = async () => {
      accept.disabled = true;
      retry.disabled = true;
      try {
        const slot = saveSlot(key);
        const ok = await slot.run(async () => {
          const next = cloud ? await sync?.verifiedRecovery() : fresh();
          if (!next) return false;
          // This modal already owns retry/cancel. A refused backup has not
          // touched the city and needs no second session-blocked modal.
          try { if (!backupOriginal(slot,key,current)) return false; }
          catch { return false; }
          await slot.install(next);
          return true;
        });
        if (ok) {
          location.reload();
          return;
        }
      } catch { /* leave original in place */ }
      message.textContent = L('Замена отменена. Проверьте свободное место и доступность сохранений.');
      retry.disabled = false;
    };
    dialog.append(accept);
  }
  if (original !== undefined) appendBackups(dialog,key,original);
  dialog.oncancel = e => e.preventDefault();
  document.body.append(dialog);
  dialog.showModal();
  ready();
  // Only a reload can start a session, with both copies checked again.
  await new Promise<never>(() => {});
}


function backups(key: string, current: string | null) {
  const slot = saveSlot(key);
  const found = new Map<string,string>();
  const add = (label: string, raw?: string | null) => {
    if (raw && raw !== current && !found.has(raw) && restoreYandex(raw)) found.set(raw,label);
  };
  add(L('Предыдущая версия'),slot.previous);
  for (const [suffix,label] of [
    ['displaced',L('Копия с устройства')],['before-reset',L('До сброса')],
    ['before-load',L('До загрузки')],['before-upload',L('До отправки')],['reset-cloud',L('Облако до сброса')],
    ['close-conflicts',L('При закрытии')],
  ]) {
    try {
      const value = slot.getItem(key + ':ya-' + suffix);
      if (!value) continue;
      if (suffix === 'close-conflicts') {
        for (const raw of JSON.parse(value)) add(label,raw);
      } else if (suffix === 'before-upload' || suffix === 'reset-cloud') {
        const packed = JSON.parse(value)?.save;
        if (typeof packed === 'string') add(label,decompressFromBase64(packed));
      } else add(label,value);
    } catch { /* Skip only this unreadable source. */ }
  }
  try {
    for (const name of Object.keys(localStorage)) {
      if (name.startsWith(key + ':ya-before-restore:') || name.startsWith(key + ':ya-damaged:'))
        add(L('До восстановления'),slot.getItem(name));
    }
  } catch { /* IndexedDB previous is still available */ }
  return found;
}

export function appendBackups(dialog: HTMLDialogElement, key: string, current: string | null, live?: () => string,
  legacy?: { copies: Set<string>; current: () => Promise<boolean> }) {
  const slot = saveSlot(key);
  const atOpen = live?.();
  for (const [raw,label] of backups(key,current)) {
    if (legacy && !legacy.copies.has(raw)) continue;
    const p = vkProgress(raw);
    const choice = document.createElement('button');
    choice.dataset.backup = '';
    choice.textContent = label + ' · ' + L('День') + ' ' + p.day + ', ' + formatClock(p.time) + ' · ' + formatMoney(p.cash);
    if (legacy) choice.textContent = (getLang() === 'en' ? 'Restore · ' : 'Восстановить · ') + choice.textContent;
    choice.onclick = async () => {
      if (!confirm(L('Восстановить эту копию? Текущую игру сохраним отдельно.'))) return;
      choice.disabled = true;
      const ok = await slot.run(async () => {
        if (legacy && !await legacy.current()) return false;
        if (slot.baseline !== current || !backups(key,current).has(raw) || live?.() !== atOpen) return false;
        if (!backupOriginal(slot,key,current)) return false;
        if (atOpen && atOpen !== current) slot.setItem(key + ':ya-before-restore:' + crypto.randomUUID(),atOpen);
        slot.setItem(key + ':ya-conflict','1');
        await slot.install(raw);
        slot.stop();
        window.dispatchEvent(new Event('gorod-dela:reset'));
        return true;
      });
      if (ok) location.reload();
      else choice.textContent = L('Замена отменена. Проверьте свободное место и доступность сохранений.');
    };
    dialog.append(choice);
  }
}

export function openBackups(key: string, live: () => string) {
  const dialog = document.createElement('dialog');
  dialog.className = 'save-recovery';
  appendBackups(dialog,key,saveSlot(key).baseline ?? null,live);
  if (!dialog.childElementCount) dialog.textContent = L('Нет проверенных резервных копий.');
  const cancel = document.createElement('button');
  cancel.textContent = L('Отмена');
  cancel.onclick = () => dialog.close();
  dialog.append(cancel);
  dialog.onclose = () => dialog.remove();
  document.body.append(dialog);
  dialog.showModal();
}
