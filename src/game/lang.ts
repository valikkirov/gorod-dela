// Начальный язык выбирается до загрузки игры; дальше меняется в той же сессии. Порядок: ?lang=en|ru → выбор игрока → язык браузера (русский
// и языки СНГ — по-русски, остальное — по-английски). Сборка для ВКонтакте — всегда по-русски.
import { getLang, L, setLang, type Lang } from '../sim/i18n';
import { EN } from '../i18n/en';
import { yandexLanguage } from './yandexSdk';
import { resolveYandexLanguage } from './yandexLanguage';

const KEY = 'gorod-dela:lang';
const YA_LANG_KEY = 'gorod-dela:yandex-lang';
const RU_LIKE = ['ru', 'uk', 'be', 'kk', 'uz', 'ky', 'tg', 'hy', 'az', 'ka', 'tk', 'mo'];

/** Строки из index.html (их нет в коде) */
const PAGE: Record<string, string> = {
  'Город дела': 'Cornerstone Cafe',
  'Меню': 'Menu',
  'День 1 · 06:00': 'Day 1 · 06:00',
  'Маленькое дело. Живая улица.': 'A small business. A living street.',
  'Включить звук': 'Turn sound on',
  'Вся улица': 'Whole street',
  Отдалить: 'Zoom out',
  Приблизить: 'Zoom in',
  'Развернуть панель': 'Expand panel',
  Звук: 'Sound',
};

function detect(): Lang {
  if (import.meta.env.VITE_PLATFORM === 'vk') return 'ru';
  if (import.meta.env.VITE_PLATFORM === 'yandex') {
    const params = new URLSearchParams(location.search);
    let saved: string | null = null;
    try { saved = localStorage.getItem(YA_LANG_KEY); } catch { /* storage unavailable */ }
    return resolveYandexLanguage(params.get('gameLang') ?? saved, yandexLanguage(), params.get('lang'), navigator.language);
  }
  try {
    const q = new URLSearchParams(location.search).get('lang');
    if (q === 'ru' || q === 'en') {
      try { localStorage.setItem(KEY, q); } catch { /* storage unavailable */ }
      return q;
    }
    const saved = localStorage.getItem(KEY);
    if (saved === 'ru' || saved === 'en') return saved;
  } catch {
    /* без хранилища — по браузеру */
  }
  const langs = navigator.languages?.length ? navigator.languages : [navigator.language ?? 'ru'];
  return RU_LIKE.includes((langs[0] ?? 'ru').slice(0, 2).toLowerCase()) ? 'ru' : 'en';
}

// Keep the full dictionary available for older saved labels in either language.
const dictionary = { ...EN, ...PAGE };
setLang(detect(), dictionary);

/** Only original static page labels are translated here, never player-entered text or live DOM. */
const labels = [...document.querySelectorAll<HTMLElement>('[aria-label], [title]')].flatMap(el =>
  ['aria-label', 'title'].flatMap(attr => {
    const key = el.getAttribute(attr);
    return key && /[А-Яа-яЁё]/.test(key) ? [{ el, attr, key }] : [];
  }));
const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
const texts: { node: Node; original: string; key: string }[] = [];
for (let node = walker.nextNode(); node; node = walker.nextNode()) {
  const original = node.nodeValue ?? '';
  const key = original.trim();
  if (key && /[А-Яа-яЁё]/.test(key)) texts.push({ node, original, key });
}
function translatePage(): void {
  document.documentElement.lang = getLang();
  document.title = L('Город дела');
  for (const { node, original, key } of texts) if (node.isConnected) node.nodeValue = original.replace(key, L(key));
  for (const { el, attr, key } of labels) if (el.isConnected) el.setAttribute(attr, L(key));
}
translatePage();

/** Language change is a UI event; it has no save, pause, navigation or SDK side effects. */
export const LANGUAGE_CHANGE = 'gorod-dela:language';
export function switchLang(): void {
  if (import.meta.env.VITE_PLATFORM === 'vk') return;
  const next = getLang() === 'ru' ? 'en' : 'ru';
  const yandex = import.meta.env.VITE_PLATFORM === 'yandex';
  const url = new URL(location.href);
  const param = yandex ? 'gameLang' : 'lang';
  try {
    localStorage.setItem(yandex ? YA_LANG_KEY : KEY, next);
    url.searchParams.delete(param);
  } catch {
    // Sandbox storage unavailable: preserve explicit choice in this URL without navigation.
    url.searchParams.set(param, next);
  }
  try { if (url.href !== location.href) history.replaceState(history.state, '', url); } catch { /* portal may restrict history */ }
  setLang(next, dictionary);
  translatePage();
  window.dispatchEvent(new Event(LANGUAGE_CHANGE));
}
