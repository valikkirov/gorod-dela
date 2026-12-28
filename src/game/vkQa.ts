/** Изолированная сборка для закрытой VK QA-группы, без доступа к игровым сохранениям prod. */
export const IS_VK_QA = import.meta.env.VITE_PLATFORM === 'vk' && import.meta.env.VITE_VK_QA === '1';

/** LocalStorage на том же origin тоже должен быть изолирован от обычного сайта. */
export function localNamespaceForMode(qa: boolean): string {
  return qa ? 'gorod-dela:vkqa' : 'gorod-dela';
}
/** Учитывает, что все /preview/* живут на одном origin/localStorage. */
export function saveNamespaceForMode(qa: boolean, pathname: string): string {
  if (qa) return localNamespaceForMode(true);
  return pathname.includes('/preview/') ? 'gorod-dela:preview' : localNamespaceForMode(false);
}
export const STORAGE_NS = localNamespaceForMode(IS_VK_QA);
/** Единый ключ основной игры: при загрузке и автосохранении всегда один и тот же. */
export const SAVE_NS = saveNamespaceForMode(
  IS_VK_QA,
  typeof location !== 'undefined' ? location.pathname : '/',
);
export const LEGACY_KEY = `${SAVE_NS}:save`;
export let SAVE_KEY = LEGACY_KEY;
export function scopeYandexKeys(scope: string) {
  if (SAVE_KEY !== LEGACY_KEY) throw Error('Session already bound');
  SAVE_KEY = LEGACY_KEY + scope;
}

/** VK Bridge хранит данные на уровне appId, а не адреса мини-приложения. */
export function vkCloudKeys(qa: boolean): {
  n: string;
  at: string;
  day: string;
  part: (i: number) => string;
} {
  const prefix = qa ? 'gdqa_' : 'gd_';
  return {
    n: `${prefix}n`,
    at: `${prefix}at`,
    day: `${prefix}day`,
    part: (i: number) => `${prefix}${i}`,
  };
}
