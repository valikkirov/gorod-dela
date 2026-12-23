import type { Lang } from '../sim/i18n';
const RU_LIKE = ['ru', 'uk', 'be', 'kk', 'uz', 'ky', 'tg', 'hy', 'az', 'ka', 'tk', 'mo'];
export function resolveYandexLanguage(manual: string | null, sdk?: string, portal?: string | null, browser?: string): Lang {
  if (manual === 'ru' || manual === 'en') return manual;
  const lang = sdk || portal || browser || 'ru';
  return RU_LIKE.includes(lang.slice(0, 2).toLowerCase()) ? 'ru' : 'en';
}
