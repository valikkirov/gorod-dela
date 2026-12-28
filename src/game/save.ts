import { client } from './clientSlot';
import { saveSlot } from './saveSlot';
import { restoreYandex } from './saveRecovery';
import { City, type CitySave } from '../sim/city';
import type { SaveData } from '../sim/simulation';
import { clearCloud, IS_PORTAL, PLATFORM, savedLocally, takeCloudSave, yandexSync } from './platform';
import { SAVE_KEY } from './vkQa';

import { L } from '../sim/i18n';
// Сохранение в браузере игрока. Каждый браузер и устройство — своя игра.
export const KEY = SAVE_KEY;
// Испытание недели хранится под своим ключом — обычная игра не затирается

export function loadGame(key = KEY): City | null {
  try {
    // Облачное сохранение (площадка или аккаунт на сайте), если его надо взять вместо местного
    const incoming = key === KEY ? takeCloudSave() : null;
    const raw = PLATFORM === 'yandex' ? saveSlot(key).baseline : client ? client.baseline : incoming ?? localStorage.getItem(key);
    if (!raw) return null;
    if (PLATFORM === 'yandex') return restoreYandex(raw);
    return City.restore(JSON.parse(raw) as CitySave | SaveData);
  } catch {
    // На Яндексе при неудаче до запуска записи срабатывает awaitRecovery.
    return null;
  }
}

export async function saveGame(city: City, key = KEY, urgent = false, initial?: { json: string; raw: string | null | undefined }): Promise<boolean> {
  const json = JSON.stringify(city.serialize());
  if (PLATFORM === 'yandex') {
    const slot = saveSlot(key);
    return slot.run(async () => {
      const current = slot.baseline ?? null;
      if (current !== null && current !== json && !restoreYandex(current)) return false;
      // Opening the menu can normalise a legacy snapshot. An idle tab has no new
      // progress to publish and should not invalidate another active session.
      const snapshot = current !== null && current === initial?.raw && json === initial.json ? current : json;
      const sync = key === KEY ? yandexSync() : undefined;
      if (current !== snapshot) sync?.localChange?.();
      await slot.install(snapshot);
      return sync ? sync.record(snapshot, urgent) : true;
    });
  }
  if (client) {
    const slot = client;
    if (slot.logical !== key) return false;
    const day = city.main.today;
    return slot.run(async () => {
      const current = slot.baseline;
      const snapshot = current && initial?.raw === current && initial.json === json ? current : json;
      await slot.commit(snapshot);
      if (key === KEY) await savedLocally(snapshot, urgent, day);
      return true;
    });
  }
  if (key === KEY) savedLocally(json, urgent, city.main.today);
  try {
    localStorage.setItem(key, json);
    return true;
  } catch { return false; }
}

export async function clearSave(key = KEY): Promise<boolean> {
  if (client) {
    const slot = client;
    if (slot.logical !== key) return false;
    return slot.run(async () => {
      const previous = slot.baseline ?? null, at = slot.at;
      if (previous) {
        const backup = slot.key + ':before-reset';
        localStorage.setItem(backup,previous);
        if (localStorage.getItem(backup) !== previous) return false;
      }
      await slot.commit(null);
      if (key === KEY && !await clearCloud()) {
        await slot.commit(previous,at);
        return false;
      }
      slot.stop();
      window.dispatchEvent(new Event('gorod-dela:reset'));
      return true;
    });
  }
  if (PLATFORM === 'yandex') {
    const slot = saveSlot(key);
    return slot.run(async () => {
      if (key === KEY) {
        if (!await clearCloud()) {
          if (slot.pendingReset) throw Error('Reset requires reconciliation');
          return false;
        }
      } else await slot.install(null);
      slot.stop();
      window.dispatchEvent(new Event('gorod-dela:reset'));
      return true;
    });
  }
  if (key === KEY && !(await clearCloud())) return false;
  try {
    localStorage.removeItem(key);
    if (localStorage.getItem(key) !== null) return false;
  } catch { return false; }
  window.dispatchEvent(new Event('gorod-dela:reset'));
  return true;
}

/** Просим браузер не стирать данные сайта сам (Safari через неделю без визитов, Chrome при нехватке места).
 * Только на втором игровом дне: в Firefox это вопрос игроку, а задавать его до того, как есть что беречь, рано */
let persistAsked = false;
function keepData(city: City): void {
  if (persistAsked || IS_PORTAL || city.main.today < 2) return;
  persistAsked = true;
  void navigator.storage?.persist?.().catch(() => false);
}

/** Автосохранение: каждые 5 секунд и когда вкладку сворачивают или закрывают */
export function autosave(city: City, key = KEY, restored = false): () => void {
  const initial = (client || PLATFORM === 'yandex') && restored
    ? { json: JSON.stringify(city.serialize()), raw: client ? client.baseline : saveSlot(key).baseline } : undefined;
  let stopped = false;
  let saving = false, pending = false, urgentPending = false;
  const save = (urgent = false, closing = false) => {
    if (stopped) return;
    if (closing && PLATFORM === 'yandex') {
      const slot = saveSlot(key);
      const next = JSON.stringify(city.serialize());
      if (next !== initial?.json || slot.baseline !== initial?.raw) {
        try { slot.stageClose(next); } catch { /* still attempt the normal commit */ }
      }
    }
    if (PLATFORM === 'yandex') {
      // Keep one active request and only the latest city while the SDK is slow.
      // The synchronous handoff above must still run for every real close.
      if (saving) {
        pending = true;
        urgentPending ||= urgent;
        return;
      }
      saving = true;
      void saveGame(city,key,urgent,initial).finally(() => {
        saving = false;
        if (pending) {
          const next = urgentPending;
          pending = urgentPending = false;
          save(next);
        }
      });
      return;
    }
    const raw = closing && client ? JSON.stringify(city.serialize()) : undefined;
    const cleanup = raw && (raw !== initial?.json || client?.baseline !== initial?.raw)
      ? client?.stageClose(raw) : undefined;
    void saveGame(city, key, urgent, initial).finally(() => {
      try { cleanup?.(); } catch { /* recovery will ignore an obsolete revision */ }
    });
    keepData(city);
  };
  if (PLATFORM === 'yandex') {
    city.main.onManagementChange = () => {
      if (!stopped) {
        try { saveSlot(key).stageClose(JSON.stringify(city.serialize()),true); }
        catch { /* absence of draft never confirms a save */ }
      }
    };
    // Capture before UI handlers can stop propagation. Serialize after they finish.
    const checkpoint = (event: Event) => {
      if (!(event.target instanceof Element) || !event.target.closest('[data-action],input,select')) return;
      const before = JSON.stringify(city.serialize());
      setTimeout(() => {
        if (!stopped && JSON.stringify(city.serialize()) !== before) save();
      });
    };
    window.addEventListener('beforeunload', () => {
      if (!stopped) save(true,true);
    });
    for (const type of ['click','change']) document.addEventListener(type,checkpoint,true);
  }
  setInterval(save, 5000);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') save(true);
  });
  window.addEventListener('pagehide', event => save(true, event.isTrusted));
  // Перед «Начать заново» отключаем, чтобы не записать старую игру поверх
  window.addEventListener('gorod-dela:reset', () => {
    stopped = true;
  });
  return () => save(true);
}

// ——— Перенос игры файлом: на другое устройство или на новый адрес игры ———

const FILE_TAG = 'gorod-dela-save';

/** Скачать текущую игру файлом */
export function exportSave(city: City): void {
  const day = city.main.today;
  const body = JSON.stringify({ tag: FILE_TAG, saved: new Date().toISOString(), data: city.serialize() });
  const url = URL.createObjectURL(new Blob([body], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = `gorod-dela-den-${day}.json`;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

/** Прочитать файл игры. Ошибка — текст для игрока, успех — null (игра уже записана, нужно перезагрузить) */
export async function importSave(file: File, key = KEY): Promise<string | null> {
  let parsed: { tag?: string; data?: SaveData | CitySave };
  try {
    parsed = JSON.parse(await file.text());
  } catch {
    return L('Это не файл игры');
  }
  if (parsed.tag !== FILE_TAG || !parsed.data) return L('Это не файл игры');
  if (PLATFORM === 'yandex') {
    const slot = saveSlot(key);
    const json = JSON.stringify(parsed.data);
    if (!restoreYandex(json)) return L('Файл от слишком старой версии игры');
    const ok = await slot.run(async () => {
      await slot.install(json);
      slot.stop();
      window.dispatchEvent(new Event('gorod-dela:reset'));
      return true;
    });
    return ok ? null : L('Замена отменена. Проверьте свободное место и доступность сохранений.');
  }
  if (client) {
    const slot = client;
    const raw = JSON.stringify(parsed.data);
    if (!restoreYandex(raw)) return L('Файл от слишком старой версии игры');
    const ok = slot.logical === key && await slot.run(async () => {
      if (slot.baseline) {
        const backup = slot.key + ':before-import';
        localStorage.setItem(backup,slot.baseline);
        if (localStorage.getItem(backup) !== slot.baseline) return false;
      }
      await slot.commit(raw);
      slot.stop();
      window.dispatchEvent(new Event('gorod-dela:reset'));
      return true;
    });
    return ok ? null : L('Замена отменена. Проверьте свободное место и доступность сохранений.');
  }
  if (!City.restore(parsed.data)) return L('Файл от слишком старой версии игры');
  // Останавливаем автосохранение, чтобы текущая игра не записалась поверх загруженной
  window.dispatchEvent(new Event('gorod-dela:reset'));
  try {
    localStorage.setItem(key, JSON.stringify(parsed.data));
  } catch {
    return L('Браузер не дал записать игру — проверь, не включён ли приватный режим');
  }
  return null;
}
