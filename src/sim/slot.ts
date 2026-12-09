// Борьба за свободное помещение (GDD, «Дорожная карта», пункт 2).
// Когда улица стала прибыльной, за неделю приходит слух: в свободное помещение присматривается новое заведение.
// На Кленовой помещение можно перехватить у хозяина улицы (платить его аренду и держать пустым) или открыть там пекарню;
// в Деловом квартале свободное помещение город разыгрывает на торгах. Не вмешался — открывается новый конкурент.
import type { NewcomerKind } from './rival';
import type { DistrictId } from './world';

export const SLOT = {
  /** Какое помещение района свободно: на Кленовой — под пекарню, в квартале — бывший фитнес-клуб */
  place: { klenovaya: 'premises-2', delovoy: 'gym' } as Record<DistrictId, string>,
  /** Полная аренда этого помещения в день */
  rent: { klenovaya: 700, delovoy: 900 } as Record<DistrictId, number>,
  /** Не раньше, чем через столько дней после открытия точки */
  fromDay: 21,
  /** Улица «прибыльная»: столько своих гостей среди жителей района */
  loyalShare: 0.08,
  /** Слух приходит за столько дней до открытия */
  rumorDays: 7,
  /** Держать помещение пустым — доля его аренды в день (полная: снял — платишь) */
  holdShare: 1,
  /** Торги города: ставка (доля аренды в день) и шанс выиграть */
  bid: { low: { share: 0.3, win: 0.5 }, high: { share: 0.6, win: 0.9 } },
  /** Отпустил помещение — новый слух не раньше чем через столько дней */
  cooldown: 28,
  /** Переезд точки в свободное помещение: перевезти зал, вывеску, оборудование */
  moveCost: { klenovaya: 20_000, delovoy: 30_000 } as Record<DistrictId, number>,
  /** Сколько привязанности теряют те, кто знал старый адрес */
  moveLoyaltyLoss: 0.5,
  /** Присоединить помещение вторым залом: ремонт и проход (аренда остаётся той же, что платишь за пустое) */
  annexCost: { klenovaya: 20_000, delovoy: 30_000 } as Record<DistrictId, number>,
} as const;

export type BidLevel = keyof typeof SLOT.bid;

export interface SlotState {
  /** rumor — идёт неделя слуха; held — держишь за собой; annex — второй зал; free — отпустил; taken — там открылся конкурент; moved — туда переехала твоя точка */
  state: 'rumor' | 'held' | 'annex' | 'free' | 'taken' | 'moved';
  kind: NewcomerKind;
  /** Конец слуха (день открытия конкурента) */
  until?: number;
  /** Сколько платишь в день, пока держишь */
  hold?: number;
  /** Ставка на торгах города */
  bid?: BidLevel;
  /** Отпустил — новый слух не раньше этого дня */
  cooldown?: number;
}

/** Против чего придёт новое заведение: бьёт по тому, на чём ты больше зарабатываешь */
export function newcomerFor(revenueByKind: Record<string, number>): NewcomerKind {
  const coffee = revenueByKind.coffee ?? 0;
  const lunch = revenueByKind.lunch ?? 0;
  const sweet = (revenueByKind.snack ?? 0) + (revenueByKind.tea ?? 0);
  if (lunch >= coffee && lunch >= sweet) return 'canteen';
  if (coffee >= sweet) return 'trendy';
  return 'patisserie';
}
