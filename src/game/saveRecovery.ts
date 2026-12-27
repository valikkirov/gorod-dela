import { saveSlot } from './saveSlot';
import { City } from '../sim/city';
import { vkProgress } from './vkProgress';
import { L } from '../sim/i18n';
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
  dialog.oncancel = e => e.preventDefault();
  document.body.append(dialog);
  dialog.showModal();
  ready();
  // Only a reload can start a session, with both copies checked again.
  await new Promise<never>(() => {});
}
