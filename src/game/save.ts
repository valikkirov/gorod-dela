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
    const raw = (key === KEY ? takeCloudSave() : null) ?? localStorage.getItem(key);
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
      const current = slot.getItem(key);
      if (current !== null && current !== json && !restoreYandex(current)) return false;
      // Opening the menu can normalise a legacy snapshot. An idle tab has no new
      // progress to publish and should not invalidate another active session.
      const snapshot = current !== null && current === initial?.raw && json === initial.json ? current : json;
      slot.setItem(key, snapshot);
      const sync = key === KEY ? yandexSync() : undefined;
      return sync ? sync.record(snapshot, urgent) : true;
    });
  }
  if (key === KEY) savedLocally(json, urgent, city.main.today);
  try {
    localStorage.setItem(key, json);
    return true;
  } catch { return false; }
}

export async function clearSave(key = KEY): Promise<boolean> {
  if (PLATFORM === 'yandex') {
    const slot = saveSlot(key);
    return slot.run(async () => {
      if (key === KEY && !(await clearCloud())) return false;
      slot.removeItem(key);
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
  const initial = PLATFORM === 'yandex' && restored
    ? { json: JSON.stringify(city.serialize()), raw: saveSlot(key).baseline } : undefined;
  let stopped = false;
  const save = (urgent = false) => {
    if (stopped) return;
    void saveGame(city, key, urgent, initial);
    keepData(city);
  };
  setInterval(save, 5000);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') save(true);
  });
  window.addEventListener('pagehide', () => save(true));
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
    const ok = await slot.run(() => {
      slot.setItem(key, json);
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
