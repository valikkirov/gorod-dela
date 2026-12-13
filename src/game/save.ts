import { City, type CitySave } from '../sim/city';
import type { SaveData } from '../sim/simulation';
import { clearCloud, CLOUD_SAVES, DEBUG_CITY, IS_PORTAL, IS_PREVIEW, stampLocalSave, syncSave, takeCloudSave } from './platform';

import { L } from '../sim/i18n';
// Сохранение в браузере игрока. Каждый браузер и устройство — своя игра.
const KEY = IS_PREVIEW ? 'gorod-dela:preview:save' : 'gorod-dela:save';
// Испытание недели хранится под своим ключом — обычная игра не затирается

function restoreSave(raw: string): City | null {
  try {
    return City.restore(JSON.parse(raw) as CitySave | SaveData);
  } catch {
    return null;
  }
}

export function loadGame(key = KEY): City | null {
  if (DEBUG_CITY) return null;
  // Если более свежая облачная копия не открывается, пробуем браузерную.
  const cloud = CLOUD_SAVES && key === KEY ? takeCloudSave() : null;
  const remoteCity = cloud ? restoreSave(cloud) : null;
  if (remoteCity) return remoteCity;
  try {
    const raw = localStorage.getItem(key);
    return raw ? restoreSave(raw) : null;
  } catch {
    return null;
  }
}

export function saveGame(city: City, key = KEY, urgent = false): void {
  if (DEBUG_CITY) return;
  const json = JSON.stringify(city.serialize());
  let storedLocally = false;
  try {
    localStorage.setItem(key, json);
    storedLocally = true;
  } catch {
    // Если браузер не принял сохранение, облако всё ещё может его принять.
  }
  if (CLOUD_SAVES && key === KEY) syncSave(json, city.main.today, urgent, storedLocally);
}

export function clearSave(key = KEY): void {
  if (DEBUG_CITY) return;
  try {
    localStorage.removeItem(key);
  } catch {
    /* нечего чистить */
  }
  if (CLOUD_SAVES && key === KEY) clearCloud();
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
export function autosave(city: City, key = KEY): void {
  if (DEBUG_CITY) return;
  let stopped = false;
  const save = (urgent = false) => {
    if (stopped) return;
    saveGame(city, key, urgent);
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
  let parsed: { tag?: string; data?: SaveData | CitySave } | null;
  let city: City | null;
  try {
    parsed = JSON.parse(await file.text());
    if (parsed?.tag !== FILE_TAG || !parsed.data) return L('Это не файл игры');
    city = City.restore(parsed.data);
  } catch {
    return L('Это не файл игры');
  }
  if (!city) return L('Файл от слишком старой версии игры');
  try {
    localStorage.setItem(key, JSON.stringify(parsed.data));
  } catch {
    return L('Браузер не дал записать игру — проверь, не включён ли приватный режим');
  }
  if (CLOUD_SAVES && key === KEY) stampLocalSave(Date.now(), city.main.today);
  // Останавливаем автосохранение только после успешной записи импорта.
  window.dispatchEvent(new Event('gorod-dela:reset'));
  return null;
}
