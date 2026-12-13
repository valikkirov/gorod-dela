import { City, type CitySave } from '../sim/city';
import type { SaveData } from '../sim/simulation';
import { L } from '../sim/i18n';
import { isFreshLogin } from './account';
import { clearCloud, cloudSaveStatus, CLOUD_SAVES, DEBUG_CITY, IS_PORTAL, IS_PREVIEW, suspendCloudSync, syncSave, takeCloudSave } from './platform';

// Сохранение в браузере игрока. Каждый браузер и устройство — своя игра.
const KEY = IS_PREVIEW ? 'gorod-dela:preview:save' : 'gorod-dela:save';
// Испытание недели хранится под своим ключом — обычная игра не затирается
const OFFLINE_KEY = 'gorod-dela:offline:save';
const STAMP = 'gorod-dela:savedAt';
const STAMP_DAY = 'gorod-dela:savedDay';
const REPLACED_AT = 'gorod-dela:saveReplacedAt';
let temporaryGame = false;

function readStorage(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function timestamp(key: string): number {
  const value = Number(readStorage(key));
  return Number.isFinite(value) ? value : 0;
}

function stampLocalSave(savedAt: number, day: number, replaced = false): void {
  try {
    localStorage.setItem(STAMP, String(savedAt));
    localStorage.setItem(STAMP_DAY, String(day));
    if (replaced) localStorage.setItem(REPLACED_AT, String(savedAt));
  } catch {
    /* без хранилища метки нет */
  }
}

function usesCloud(key: string): boolean {
  return CLOUD_SAVES && key === KEY;
}

function saveTemporarily(key: string): boolean {
  return usesCloud(key) && (temporaryGame || cloudSaveStatus() === 'unavailable');
}

function writeToBrowser(key: string, json: string | null, savedAt: number, temporary: boolean): void {
  if (temporary) localStorage.setItem(OFFLINE_KEY, JSON.stringify({ savedAt, json }));
  else if (json === null) localStorage.removeItem(key);
  else localStorage.setItem(key, json);
}

function restoreSave(raw: string): City | null {
  try {
    return City.restore(JSON.parse(raw) as CitySave | SaveData);
  } catch {
    return null;
  }
}

/** undefined — временной игры нет, null — игрок сбросил временную игру. */
function loadTemporarySave(regularStamp: number): City | null | undefined {
  const raw = readStorage(OFFLINE_KEY);
  if (raw === null) return;
  try {
    const copy = JSON.parse(raw) as { savedAt: number; json: string | null } | null;
    if (!copy || !Number.isFinite(copy.savedAt) || copy.savedAt < regularStamp) return;
    if (copy.json === null) return null;
    if (typeof copy.json === 'string') return restoreSave(copy.json) ?? undefined;
  } catch {
    /* повреждённую временную копию пропускаем */
  }
}

export function loadGame(key = KEY): City | null {
  if (DEBUG_CITY) return null;
  const raw = readStorage(key);
  const local = raw ? restoreSave(raw) : null;
  if (!usesCloud(key)) return local;

  temporaryGame = false;
  const stamp = timestamp(STAMP);
  const cloud = takeCloudSave();
  if (cloud) {
    const remote = restoreSave(cloud.json);
    if (remote) {
      // При первом входе обе копии могли развиваться отдельно, поэтому сравниваем дни.
      if (isFreshLogin() && stamp > 0) return !local || remote.main.today >= local.main.today ? remote : local;
      // Импорт и сброс — явная замена игры, в том числе на более ранний день.
      const localReset = raw === null && readStorage(STAMP_DAY) === '0';
      if ((local || localReset) && timestamp(REPLACED_AT) > cloud.savedAt) return local;
      if (!local || remote.main.today > local.main.today || cloud.savedAt > stamp) return remote;
      return local;
    }
    suspendCloudSync();
  }

  const temporary = loadTemporarySave(stamp);
  if (temporary === undefined) return local;
  // Если сессия истекла, продолжаем хранить временную игру отдельно до проверки облака.
  temporaryGame = cloudSaveStatus() === 'disabled';
  return temporary;
}

export function saveGame(city: City, key = KEY, urgent = false): void {
  if (DEBUG_CITY) return;
  const json = JSON.stringify(city.serialize());
  const savedAt = Date.now();
  const temporary = saveTemporarily(key);
  let storedLocally = false;
  try {
    writeToBrowser(key, json, savedAt, temporary);
    storedLocally = true;
  } catch {
    // Если браузер не принял сохранение, облако всё ещё может его принять.
  }
  if (usesCloud(key) && !temporary) {
    if (storedLocally) stampLocalSave(savedAt, city.main.today);
    syncSave(json, savedAt, city.main.today, urgent);
  }
}

export function clearSave(key = KEY): void {
  if (DEBUG_CITY) return;
  const savedAt = Date.now();
  const temporary = saveTemporarily(key);
  try {
    writeToBrowser(key, null, savedAt, temporary);
    if (usesCloud(key) && !temporary) stampLocalSave(savedAt, 0, true);
  } catch {
    /* нечего чистить */
  }
  if (usesCloud(key) && !temporary) clearCloud(savedAt);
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
  const savedAt = Date.now();
  const temporary = saveTemporarily(key);
  try {
    writeToBrowser(key, JSON.stringify(parsed.data), savedAt, temporary);
  } catch {
    return L('Браузер не дал записать игру — проверь, не включён ли приватный режим');
  }
  if (usesCloud(key) && !temporary) stampLocalSave(savedAt, city.main.today, true);
  // Останавливаем автосохранение только после успешной записи импорта.
  window.dispatchEvent(new Event('gorod-dela:reset'));
  return null;
}
