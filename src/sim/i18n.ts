// Перевод игры. Ключ — русский текст, как он написан в коде: L('Склад') и tr`Гостей: ${n}` (в ключе — «Гостей: {0}»).
// По-русски всё возвращается как есть. По-английски — из словаря (src/i18n/en.ts, его подставляет setLang),
// а русские значения внутри шаблонов (названия мест, блюд) переводятся по тому же словарю; чего в словаре
// нет (имена жителей) — транслитерация. Язык может меняться без перезапуска (src/game/lang.ts).
// Модуль без DOM: симуляция остаётся детерминированной, от языка зависят только тексты.

export type Lang = 'ru' | 'en';

let lang: Lang = 'ru';
let dict: Record<string, string> = {};
let revision = 0;
let reverse: Record<string, string> = {};
/** Ключи, которых не нашлось в словаре — для проверки перевода (window.missingTr) */
export const missing = new Set<string>();

export function getLang(): Lang {
  return lang;
}

export function setLang(l: Lang, dictionary: Record<string, string> = {}): void {
  lang = l;
  revision++;
  dict = Object.create(null);
  reverse = Object.create(null);
  for (const [k, v] of Object.entries(dictionary)) {
    dict[norm(k)] = v;
    reverse[norm(v)] ??= k;
  }
  missing.clear();
}

/** Static collections of labels must resolve in the current locale, not at module import. */
export function localizedList<T extends readonly unknown[]>(factory: () => T): T {
  let cache = factory();
  let current = revision;
  const target = [...cache];
  for (let i = 0; i < target.length; i++) Object.defineProperty(target, i, {
    enumerable: true,
    get() {
      if (current !== revision) { cache = factory(); current = revision; }
      return cache[i];
    },
  });
  return target as unknown as T;
}

/** Display an existing known label from an older save; never use for user-entered names. */
export function knownLabel(s: string): string {
  return lang === 'en' ? dict[norm(s)] ?? s : reverse[norm(s)] ?? s;
}

// Legacy reports store already-rendered text. Match complete known templates, never arbitrary substrings.
// A non-matching historical sentence is displayed as recorded rather than guessed or transliterated.
let historyVersion = -1;
let historyRules: { re: RegExp; source: number[]; target: string }[] = [];
const regexEscape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export function historicalText(text: string): string {
  const normalized = norm(text);
  const exact = lang === 'en' ? dict[normalized] : reverse[normalized];
  if (exact !== undefined) return exact;
  if (historyVersion !== revision) {
    historyVersion = revision;
    historyRules = [];
    for (const [ru, en] of Object.entries(dict)) {
      const from = lang === 'en' ? ru : norm(en), target = lang === 'en' ? en : ru;
      if (/[<>]/.test(from + target) || from.length > 240) continue;
      const source = [...from.matchAll(/\{(\d+)\}/g)].map(m => Number(m[1]));
      const dest = [...target.matchAll(/\{(\d+)\}/g)].map(m => Number(m[1]));
      if (!source.length || new Set(source).size !== source.length || source.slice().sort().join() !== dest.slice().sort().join()) continue;
      if (from.replace(/\{\d+\}/g, '').trim().length < 8) continue;
      const pattern = from.split(/\{\d+\}/g).map(regexEscape).join('(.+?)');
      historyRules.push({ re: new RegExp('^' + pattern + '$'), source, target });
    }
  }
  for (const { re, source, target } of historyRules) {
    const m = re.exec(normalized);
    if (!m) continue;
    // Values could contain player-chosen names. Preserve them verbatim.
    return target.replace(/\{(\d+)\}/g, (_, i: string) => m[source.indexOf(Number(i)) + 1] ?? '');
  }
  return text;
}

/** Text entered by the player is not a translation key, even inside a translated template. */
export function verbatim(s: string): { toString(): string } {
  return { toString: () => s };
}

/** Locale-aware decimal quantities. No rounding of the underlying simulation state. */
export function decimal(n: number, digits = 1, min = digits): string {
  return n.toLocaleString(lang === 'ru' ? 'ru-RU' : 'en-US', { minimumFractionDigits: min, maximumFractionDigits: digits });
}

const norm = (s: string): string => s.replace(/ /g, ' ');
const CYR = /[А-Яа-яЁё]/;

const TRANSLIT: Record<string, string> = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'yo', ж: 'zh', з: 'z', и: 'i', й: 'y', к: 'k', л: 'l', м: 'm',
  н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'kh', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'shch',
  ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya',
};

/** Имена и прочее без перевода — латиницей: «Зинаида Смирнова» → «Zinaida Smirnova» */
export function translit(s: string): string {
  return s.replace(/[А-Яа-яЁё]/g, (ch) => {
    const low = ch.toLowerCase();
    const t = TRANSLIT[low] ?? ch;
    return ch === low ? t : t.charAt(0).toUpperCase() + t.slice(1);
  });
}

/** Перевести значение, вставленное в шаблон: строка из словаря, иначе латиницей */
function value(v: unknown): unknown {
  if (typeof v !== 'string' || !CYR.test(v)) return v;
  const hit = dict[norm(v)];
  if (hit !== undefined) return hit;
  // Разметка с уже переведённым текстом (и словом «Русский» в переключателе языка) — как есть
  if (v.includes('<')) return v;
  missing.add(v);
  return translit(v);
}

/** Обычная строка */
export function L(s: string): string {
  if (lang === 'ru') return s;
  const hit = dict[norm(s)];
  if (hit !== undefined) return hit;
  missing.add(s);
  return translit(s);
}

const keys = new WeakMap<TemplateStringsArray, string>();

function keyOf(strings: TemplateStringsArray): string {
  let k = keys.get(strings);
  if (k === undefined) {
    k = norm(strings.reduce((acc, s, i) => (i === 0 ? s : `${acc}{${i - 1}}${s}`), ''));
    keys.set(strings, k);
  }
  return k;
}

/** Шаблон: tr`Гостей сегодня: ${n}`. В переводе места значений — {0}, {1}…, порядок можно менять */
export function tr(strings: TemplateStringsArray, ...values: unknown[]): string {
  if (lang === 'ru') {
    let out = strings[0];
    for (let i = 0; i < values.length; i++) out += String(values[i]) + strings[i + 1];
    return out;
  }
  const key = keyOf(strings);
  const pattern = dict[key];
  if (pattern === undefined) {
    missing.add(key);
    let out = translit(strings[0]);
    for (let i = 0; i < values.length; i++) out += String(value(values[i])) + translit(strings[i + 1]);
    return out;
  }
  return pattern.replace(/\{(\d+)\}/g, (_, i: string) => String(value(values[Number(i)])));
}

/** Число по-английски или по-русски: 12 345 или 12,345 */
export function num(n: number): string {
  return Math.round(n).toLocaleString(lang === 'ru' ? 'ru-RU' : 'en-US');
}
