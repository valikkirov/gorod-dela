/** Изолированная сборка для закрытой VK QA-группы, без доступа к игровым сохранениям prod. */
export const IS_VK_QA = import.meta.env.VITE_PLATFORM === 'vk' && import.meta.env.VITE_VK_QA === '1';

/** LocalStorage на том же origin тоже должен быть изолирован от обычного сайта. */
export function localNamespaceForMode(qa: boolean): string {
  return qa ? 'gorod-dela:vkqa' : 'gorod-dela';
}
export const STORAGE_NS = localNamespaceForMode(IS_VK_QA);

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
