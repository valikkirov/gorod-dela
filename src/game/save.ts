import { City, type CitySave } from '../sim/city';
import type { SaveData } from '../sim/simulation';
import { L } from '../sim/i18n';
import { accountCloudVersion, accountStorageId, isFreshLogin } from './account';
import { clearCloud, cloudSaveStatus, CLOUD_SAVES, DEBUG_CITY, IS_PORTAL, IS_PREVIEW, suspendCloudSync, syncSave, takeCloudSave } from './platform';

// Сохранение в браузере игрока. Каждый браузер и устройство — своя игра.
const KEY = IS_PREVIEW ? 'gorod-dela:preview:save' : 'gorod-dela:save';
// Испытание недели хранится под своим ключом — обычная игра не затирается
const OFFLINE_KEY = 'gorod-dela:offline:save';
const STAMP = 'gorod-dela:savedAt';
const STAMP_DAY = 'gorod-dela:savedDay';
const REPLACED_AT = 'gorod-dela:saveReplacedAt';
const TEMPORARY_PARAM = 'temporary-save';
let temporaryGame = false;
let resettingKey: string | null = null;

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

function stampLocalSave(slot: SaveSlot, savedAt: number, day: number, replaced = false): void {
  try {
    localStorage.setItem(slot.stamp, String(savedAt));
    localStorage.setItem(slot.day, String(day));
    if (replaced) localStorage.setItem(slot.replacedAt, String(savedAt));
    const version = accountCloudVersion();
    if (slot.account && version !== undefined) localStorage.setItem(slot.cloudBase, String(version));
  } catch {
    /* без хранилища метки нет */
  }
}

function usesCloud(key: string): boolean {
  return CLOUD_SAVES && key === KEY;
}

function saveSlot(key: string) {
  const account = usesCloud(key) ? accountStorageId() : null;
  const suffix = account ? `:account:${account}` : '';
  return {
    account,
    main: key + suffix,
    offline: OFFLINE_KEY + suffix,
    stamp: STAMP + suffix,
    day: STAMP_DAY + suffix,
    replacedAt: REPLACED_AT + suffix,
    cloudBase: 'gorod-dela:cloudBase' + suffix,
  };
}

type SaveSlot = ReturnType<typeof saveSlot>;

export function isTemporaryGame(key = KEY): boolean {
  return usesCloud(key) && (temporaryGame || cloudSaveStatus() === 'unavailable');
}

function writeToBrowser(slot: SaveSlot, json: string | null, savedAt: number, temporary: boolean): void {
  if (temporary) localStorage.setItem(slot.offline, JSON.stringify({ savedAt, json }));
  else if (json === null) localStorage.removeItem(slot.main);
  else localStorage.setItem(slot.main, json);
}

function restoreSave(raw: string): City | null {
  try {
    return City.restore(JSON.parse(raw) as CitySave | SaveData);
  } catch {
    return null;
  }
}

/** В записи со сбросом есть метка, но нет города. */
function readTemporarySave(slot: SaveSlot): { savedAt: number; city: City | null } | null {
  const raw = readStorage(slot.offline);
  if (raw === null) return null;
  try {
    const copy = JSON.parse(raw) as { savedAt: number; json: string | null } | null;
    if (!copy || !Number.isFinite(copy.savedAt)) return null;
    if (copy.json === null) return { savedAt: copy.savedAt, city: null };
    const city = typeof copy.json === 'string' ? restoreSave(copy.json) : null;
    return city ? { savedAt: copy.savedAt, city } : null;
  } catch {
    return null;
  }
}

/** Для открытия или скачивания копии её возраст относительно обычной игры не имеет значения. */
export function loadTemporaryGame(key = KEY): City | null {
  return usesCloud(key) ? readTemporarySave(saveSlot(key))?.city ?? null : null;
}

export function switchSave(temporary: boolean, key = KEY): void {
  if (!usesCloud(key)) return;
  const url = new URL(location.href);
  if (temporary) url.searchParams.set(TEMPORARY_PARAM, '1');
  else url.searchParams.delete(TEMPORARY_PARAM);
  if (url.href !== location.href) history.replaceState(history.state, '', url);
  location.reload();
}

export function loadGame(key = KEY): City | null {
  if (DEBUG_CITY) return null;
  const slot = saveSlot(key);
  const raw = readStorage(slot.main);
  const local = raw ? restoreSave(raw) : null;
  if (!usesCloud(key)) return local;

  temporaryGame = false;
  const stamp = timestamp(slot.stamp);
  const cloud = takeCloudSave();
  const remote = cloud ? restoreSave(cloud.json) : null;
  if (cloud && !remote) suspendCloudSync();

  if (new URLSearchParams(location.search).get(TEMPORARY_PARAM) === '1') {
    const temporary = readTemporarySave(slot);
    if (temporary) {
      temporaryGame = true;
      return temporary.city;
    }
  }

  const base = slot.account ? readStorage(slot.cloudBase) : null;
  const status = cloudSaveStatus();
  if (remote && slot.account && status === 'unavailable') {
    // Старый сервер позволяет загрузить облачную игру как основу для временной.
    const temporary = readTemporarySave(slot);
    return temporary && temporary.savedAt >= stamp ? temporary.city : remote;
  }
  const remoteChanged = slot.account && status === 'ready' && base !== String(accountCloudVersion());
  if (remoteChanged && (remote || base !== null)) {
    // Другая вкладка или устройство уже изменили облако. Локальную игру можно открыть отдельно.
    if (local && raw && readStorage(slot.offline) === null) {
      try { writeToBrowser(slot, raw, stamp, true); } catch { /* браузер не принял ещё одну копию */ }
    }
    return remote;
  }

  if (cloud && remote) {
    if (!slot.account && isFreshLogin() && stamp > 0) return !local || remote.main.today >= local.main.today ? remote : local;
    // Импорт и сброс — явная замена игры, в том числе на более ранний день.
    const localReset = raw === null && readStorage(slot.day) === '0';
    if ((local || localReset) && timestamp(slot.replacedAt) > cloud.savedAt) return local;
    if (!local || remote.main.today > local.main.today || cloud.savedAt > stamp) return remote;
    return local;
  }

  const temporary = readTemporarySave(slot);
  if (slot.account && status === 'ready' && raw === null && stamp === 0 && !temporary) {
    // Первую облачную игру можно начать с гостевой копии. Гостевой файл сохраняется на месте.
    const guest = readStorage(key);
    if (guest) return restoreSave(guest);
  }
  if (!temporary || temporary.savedAt < stamp) return local;
  // При подтверждённо пустом облаке продолжаем временную игру только если основная ещё не создавалась.
  if (status === 'ready') return raw === null && stamp === 0 ? temporary.city : local;
  // После истечения сессии временная игра остаётся отдельной до проверки облака.
  temporaryGame = true;
  return temporary.city;
}

export function saveGame(city: City, key = KEY, urgent = false): void {
  if (DEBUG_CITY || resettingKey === key) return;
  const slot = saveSlot(key);
  const json = JSON.stringify(city.serialize());
  const savedAt = Date.now();
  const temporary = isTemporaryGame(key);
  let storedLocally = false;
  try {
    writeToBrowser(slot, json, savedAt, temporary);
    storedLocally = true;
  } catch {
    // Если браузер не принял сохранение, облако всё ещё может его принять.
  }
  if (usesCloud(key) && !temporary) {
    if (storedLocally) stampLocalSave(slot, savedAt, city.main.today);
    syncSave(json, savedAt, city.main.today, urgent);
  }
}

export async function clearSave(key = KEY): Promise<boolean> {
  if (DEBUG_CITY) return true;
  if (resettingKey !== null) return false;
  const slot = saveSlot(key);
  const temporary = isTemporaryGame(key);
  if (usesCloud(key) && !temporary && cloudSaveStatus() === 'ready') {
    resettingKey = key;
    try {
      if (!(await clearCloud(Date.now()))) return false;
    } finally {
      resettingKey = null;
    }
  }
  const savedAt = Date.now();
  try {
    writeToBrowser(slot, null, savedAt, temporary);
    if (usesCloud(key) && !temporary) stampLocalSave(slot, savedAt, 0, true);
  } catch {
    /* нечего чистить */
  }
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
export function exportSave(city: City, temporary = false): void {
  const day = city.main.today;
  const body = JSON.stringify({
    tag: FILE_TAG, saved: new Date().toISOString(), data: city.serialize(), temporary: temporary || undefined,
  });
  const url = URL.createObjectURL(new Blob([body], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = temporary ? `gorod-dela-temporary-day-${day}.json` : `gorod-dela-den-${day}.json`;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

/** Прочитать файл игры. Ошибка — текст для игрока, успех — null (игра уже записана, нужно перезагрузить) */
export async function importSave(file: File, key = KEY, confirmReplacement?: () => boolean): Promise<string | null> {
  let parsed: { tag?: string; data?: SaveData | CitySave; temporary?: boolean } | null;
  let city: City | null;
  try {
    parsed = JSON.parse(await file.text());
    if (parsed?.tag !== FILE_TAG || !parsed.data) return L('Это не файл игры');
    city = City.restore(parsed.data);
  } catch {
    return L('Это не файл игры');
  }
  if (!city) return L('Файл от слишком старой версии игры');
  if (resettingKey === key) return L('Сброс игры ещё выполняется.');
  const slot = saveSlot(key);
  const temporary = isTemporaryGame(key);
  if (parsed.temporary === true && !temporary && !confirmReplacement?.()) {
    return L('Импорт отменён. Текущая игра сохранена.');
  }
  const savedAt = Date.now();
  try {
    writeToBrowser(slot, JSON.stringify(parsed.data), savedAt, temporary);
  } catch {
    return L('Браузер не дал записать игру — проверь, не включён ли приватный режим');
  }
  if (usesCloud(key) && !temporary) stampLocalSave(slot, savedAt, city.main.today, true);
  // Останавливаем автосохранение только после успешной записи импорта.
  window.dispatchEvent(new Event('gorod-dela:reset'));
  return null;
}
