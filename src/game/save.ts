import { restoreYandex } from './saveRecovery';
import { City, type CitySave } from '../sim/city';
import type { SaveData } from '../sim/simulation';
import { clearCloud, IS_PORTAL, PLATFORM, savedLocally, takeCloudSave } from './platform';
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

// Recheck a changed slot (e.g. another tab) before autosave or manual save.
const verified = new Map<string, string>();
function writable(key: string): boolean {
  try {
    const raw = localStorage.getItem(key);
    if (raw === null || verified.get(key) === raw) return true;
    if (!restoreYandex(raw)) return false;
    verified.set(key, raw);
    return true;
  } catch { return false; }
}

export function saveGame(city: City, key = KEY, urgent = false): void {
  if (PLATFORM === 'yandex' && !writable(key)) return;
  const json = JSON.stringify(city.serialize());
  if (key === KEY && PLATFORM !== 'yandex') savedLocally(json, urgent, city.main.today);
  try {
    const dated = key === KEY && PLATFORM === 'yandex' && localStorage.getItem(key) !== json;
    if (dated) localStorage.removeItem(key + ':ya-local-date');
    localStorage.setItem(key, json);
    if (PLATFORM === 'yandex') verified.set(key, json);
    if (dated) localStorage.setItem(key + ':ya-local-date', String(Date.now()));
  } catch {
    // Приватный режим или переполнено — игра идёт дальше без сохранения
  }
  if (key === KEY && PLATFORM === 'yandex') savedLocally(json, urgent, city.main.today);
}

export async function clearSave(key = KEY): Promise<boolean> {
  if (key === KEY && !(await clearCloud())) return false;
  try {
    localStorage.removeItem(key);
    if (localStorage.getItem(key) !== null) return false;
  } catch {
    return false;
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
export function autosave(city: City, key = KEY): () => void {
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
  if (PLATFORM === 'yandex' && !writable(key)) return L('Замена отменена. Проверьте свободное место и доступность сохранений.');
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
