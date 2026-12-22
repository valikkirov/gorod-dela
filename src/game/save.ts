import { City } from '../sim/city';
import { allowLocalRecovery, backupOriginals, cloudIntegrityBlocked, guardLocalWrite, integrityIssues, localIntegrityBlocked, markIntegrityIssue, readLocalSnapshot, rememberLocalValue, restoreSnapshot } from './saveIntegrity';
import { clearCloud, IS_PORTAL, savedLocally, takeCloudSave } from './platform';
import { SAVE_KEY } from './vkQa';

import { getLang, L } from '../sim/i18n';
// Сохранение в браузере игрока. Каждый браузер и устройство — своя игра.
export const KEY = SAVE_KEY;
// Испытание недели хранится под своим ключом — обычная игра не затирается

const recoveryCandidates = new Map<string, string>();

export function loadGame(key = KEY): City | null {
  const local = readLocalSnapshot(key);
  const raw = key === KEY ? takeCloudSave() : null;
  const cloud = raw === null ? null : restoreSnapshot(raw);
  if (raw !== null && !cloud) markIntegrityIssue(key, 'cloud', raw);
  if (cloud && raw !== null) recoveryCandidates.set(key, raw);
  else if (local.city && local.raw !== null) recoveryCandidates.set(key, local.raw);
  return cloud ?? local.city;
}

export function saveGame(city: City, key = KEY, urgent = false): void {
  if (!guardLocalWrite(key)) return;
  const json = JSON.stringify(city.serialize());
  try {
    localStorage.setItem(key, json);
    rememberLocalValue(key, json);
  } catch {
    return;
  }
  if (key === KEY) savedLocally(json, urgent, city.main.today);
}

export async function clearSave(key = KEY): Promise<boolean> {
  if (!guardLocalWrite(key) || cloudIntegrityBlocked(key)) return false;
  if (key === KEY && !(await clearCloud())) return false;
  try {
    localStorage.removeItem(key);
    if (localStorage.getItem(key) !== null) return false;
    rememberLocalValue(key, null);
  } catch {
    return false;
  }
  window.dispatchEvent(new Event('gorod-dela:reset'));
  return true;
}

/** Explicit recovery: restore only a validated whole copy after preserving raw originals.
 * The current session may then save locally; cloud remains blocked. */
export function recoverLocalSave(key = KEY): boolean {
  const candidate = recoveryCandidates.get(key);
  if (!candidate || !restoreSnapshot(candidate) || !localIntegrityBlocked(key)) return false;
  try {
    const original = localStorage.getItem(key);
    if (!backupOriginals(key, original)) return false;
    localStorage.setItem(key, candidate);
    if (localStorage.getItem(key) !== candidate) return false;
    rememberLocalValue(key, candidate);
    allowLocalRecovery(key);
    return true;
  } catch { return false; }
}

/** Visible before play; a temporary city never replaces an original on timer/pagehide. */
export function showSaveRecovery(key = KEY): void {
  if (!localIntegrityBlocked(key)) return;
  const existingPanel = document.querySelector('[data-save-recovery]');
  if (existingPanel) existingPanel.remove();
  // Two languages, independent of the older translation dictionary.
  const en = getLang() === 'en';
  const t = (ru: string, english: string) => en ? english : ru;
  const panel = document.createElement('section');
  panel.setAttribute('role', 'alert');
  panel.setAttribute('data-save-recovery', '');
  Object.assign(panel.style, { position: 'fixed', left: '12px', right: '12px', top: '12px',
    zIndex: '100000', maxWidth: '560px', margin: '0 auto', background: '#fff8e8',
    color: '#30271e', border: '2px solid #a7682f', borderRadius: '12px', padding: '14px',
    boxShadow: '0 3px 16px #0005', fontSize: '15px' });
  const title = document.createElement('strong');
  title.textContent = t('Сохранение защищено', 'Save protected');
  const note = document.createElement('p');
  note.textContent = t('Найдена повреждённая или несовместимая копия. Автосохранение и облачная запись остановлены. Исходные данные не удалены. Можно играть временно без записи.', 'A damaged or incompatible save was found. Autosave and cloud writes are paused. The originals have not been deleted. You can play temporarily without saving.');
  const details = document.createElement('div');
  details.append(note);
  const toggle = document.createElement('button');
  toggle.type = 'button';
  toggle.textContent = t('Свернуть', 'Minimize');
  toggle.style.marginLeft = '8px';
  toggle.onclick = () => { details.hidden = !details.hidden; toggle.textContent = details.hidden ? t('Подробнее', 'Details') : t('Свернуть', 'Minimize'); };
  panel.append(title, toggle, details);
  const add = (label: string, fn: () => void) => {
    const btn = document.createElement('button');
    btn.textContent = label;
    btn.type = 'button';
    btn.style.margin = '4px';
    btn.addEventListener('click', fn);
    details.append(btn);
    return btn;
  };
  if (recoveryCandidates.has(key)) {
    const restore = add(t('Восстановить целую копию локально', 'Recover intact copy locally'), () => {
      if (!recoverLocalSave(key)) {
        note.textContent = t('Не удалось подтвердить резервную копию. Запись остаётся отключённой.', 'Backup could not be verified. Saving remains disabled.');
        return;
      }
      restore.disabled = true;
      note.textContent = t('Исходные копии сохранены в браузере. Локальная запись включена, облачная запись отключена до следующей проверенной загрузки.', 'Original copies were backed up in this browser. Local saving is enabled; cloud writes are disabled until the next verified load.');
    });
  }
  if (!IS_PORTAL && integrityIssues(key).some(i => i.raw !== null)) add(t('Скачать исходные копии', 'Download originals'), () => {
    const raw = JSON.stringify(integrityIssues(key));
    const url = URL.createObjectURL(new Blob([raw], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url; a.download = 'gorod-dela-recovery-originals.json';
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  });
  document.body.append(panel);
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
  let parsed: { tag?: string; data?: unknown } | null;
  try {
    parsed = JSON.parse(await file.text());
  } catch {
    return L('Это не файл игры');
  }
  if (!parsed || parsed.tag !== FILE_TAG || !parsed.data) return L('Это не файл игры');
  if (!City.restore(structuredClone(parsed.data))) return L('Файл от слишком старой версии игры');
  // Preserve the actual existing bytes before replacing them, not a reconstructed city.
  try {
    const original = localStorage.getItem(key);
    const json = JSON.stringify(parsed.data);
    if (!backupOriginals(key, original)) return getLang() === 'en' ? 'Could not preserve the original save' : 'Не удалось сохранить резервную копию';
    localStorage.setItem(key, json);
    if (localStorage.getItem(key) !== json) return getLang() === 'en' ? 'Could not verify the saved game' : 'Не удалось записать игру';
    rememberLocalValue(key, json);
    window.dispatchEvent(new Event('gorod-dela:reset'));
  } catch {
    return L('Браузер не дал записать игру — проверь, не включён ли приватный режим');
  }
  return null;
}
