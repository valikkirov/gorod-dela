import type { IngredientId } from '../sim/stock';
import type { DayReport } from '../sim/cafe';
import { L } from '../sim/i18n';
import { MARINA, ZINAIDA, LESHA } from '../sim/regulars';
import type { HeroId } from '../sim/heroes';

export function mentor(step: string): { id: HeroId; name: string } {
  if (step === 'resident' || step === 'card' || step === 'guess' || step === 'memory')
    return { id: 'zinaida', name: ZINAIDA };
  if (step === 'open' || step === 'speed' || step === 'venue') return { id: 'architect', name: L('Архитектор') };
  if (['menu', 'price', 'reaction', 'guest', 'first'].includes(step)) return { id: 'lesha', name: LESHA };
  return { id: 'marina', name: MARINA };
}

/** Упоминаем только то, что есть в отчёте. Причину решения покупателя не придумываем. */
export function nextIdea(r: Pick<DayReport, 'missed' | 'guests' | 'profit'>): string {
  const hints = [
    [r.missed['no-item'], L('Люди не нашли нужного в меню. Посмотри, какие блюда они искали.')],
    [r.missed['out-of-stock'], L('Заказы сорвались из-за нехватки продуктов. Проверь запас на завтра.')],
    [r.missed.expensive, L('Для части жителей цены высоки. Сравни цену с их бюджетом.')],
    [(r.missed.queue ?? 0) + (r.missed['no-time'] ?? 0), L('Не все дождались заказа. Проверь смены в часы пик.')],
    [r.missed.unaware, L('Кто-то прошёл мимо. Посмотри, сколько жителей знают о тебе.')],
  ] as const;
  const best = [...hints].sort((a, b) => (b[0] ?? 0) - (a[0] ?? 0))[0];
  if (best[0]) return best[1];
  if (!r.guests) return L('Сегодня без продаж. Сверь часы работы с потоком на улице.');
  return r.profit < 0
    ? L('Расходы превысили выручку. Найди самую крупную статью расходов.')
    : L('Какое блюдо покупали чаще? Проверь, хватит ли продуктов на завтра.');
}

export type StockDecision =
  | { kind: 'leave' }
  | { kind: 'order' | 'weekday' | 'weekend'; id: IngredientId; old: number; value: number };

export interface LessonState {
  residentId?: number;
  decision?: StockDecision;
  guess?: 'drink' | 'snack' | 'lunch';
  replay?: boolean;
  step: string;
  seed: number;
  day: number;
}

/** Возвращаем точный шаг только для той же игры и смены. */
export function resumeLesson(saved: LessonState | null, seed: number, day: number, opened: boolean): string | null {
  if (!opened) {
    return saved?.step === 'card' && saved.seed === seed && saved.day === day && !saved.replay &&
      Number.isInteger(saved.residentId) && saved.residentId! >= 0 ? 'card' : 'resident';
  }
  if (!saved || saved.seed !== seed || !Number.isInteger(saved.day) || saved.day > day) return null;
  if (saved.replay) return 'topics';
  if (saved.day < day) return 'report';
  switch (saved.step) {
    case 'reaction':
      return 'speed';
    case 'detail':
    case 'reportMemory':
      return 'report';
    case 'venue':
    case 'open':
    case 'menu':
    case 'price':
      return 'menu';
    case 'speed':
    case 'guest':
      return 'speed';
    case 'quiet':
    case 'memory':
    case 'first':
    case 'stock':
      return 'stock';
    case 'stockResult':
      return saved.decision ? 'stockResult' : 'stock';
    case 'plan':
    case 'wait':
    case 'report':
      return saved.step;
    default:
      return null;
  }
}
