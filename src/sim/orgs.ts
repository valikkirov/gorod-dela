// Клиенты района (GDD, часть 2, «Глубина в двух районах»): организации, которые заказывают у точки игрока
// каждый будний день. У каждой — своё здание на карте, свой заказ и свои условия.
// Организация узнаёт о точке через сотрудников: когда о ней знает доля aware работающих там жителей,
// приходит предложение договора. Доверие (0–100) растёт за заказы вовремя и падает за срывы.
import { L } from './i18n';
import type { DistrictId } from './world';

export type OrgId = 'tax' | 'accounting' | 'cowork' | 'institute';
export type OrgLineKind = 'lunch' | 'coffee' | 'snack';

export interface OrgDef {
  id: OrgId;
  /** Район и здание на карте — там работают сотрудники (школа есть и на Кленовой, но институт — только в квартале) */
  district: DistrictId;
  placeId: string;
  name: string;
  icon: string;
  /** Во сколько забирают заказ */
  minute: number;
  /** Сколько минут можно опоздать: стойка занята дольше — заказ сорван */
  grace: number;
  /** Что заказывают каждый будний день */
  lines: { kind: OrgLineKind; qty: number; prefer?: string }[];
  discount: number;
  /** Цена порции по договору — одна на любое блюдо вида (абонемент); нет — цена меню */
  fixedPrice?: number;
  /** Платят за неделю вперёд; сорванный день возвращаем */
  prepay?: boolean;
  /** Через сколько дней после заказа приходят деньги (0 — сразу) */
  payDelay: number;
  /** Неделя отчётности (каждая четвёртая): заказ во столько раз больше */
  rush?: number;
}

export const ORG = {
  /** Доля сотрудников, которые знают о точке, — тогда организация предлагает договор */
  aware: 0.3,
  /** Не раньше этого дня работы точки */
  fromDay: 5,
  /** Срок договора — будних заказов */
  weekdays: 10,
  /** Первый срыв — предупреждение (70 → 45), второй — разрыв (45 → 20 < 40) */
  trust: { start: 70, ok: 5, miss: 25, renew: 80, drop: 40 },
  /** Расторгли — не обращаются столько дней; отказались — предложат снова через declineDays */
  banDays: 28,
  declineDays: 14,
  /** Продлили — на столько порций больше в каждой строке (до maxGrow сверху исходного) */
  grow: 2,
  maxGrow: 6,
  /** Сборка заказа: минут на порцию в долях от обслуживания гостя (без скидки за партию — заказ правда занимает стойку) */
  prepFactor: 1,
} as const;

export const ORGS: Record<OrgId, OrgDef> = {
  tax: {
    id: 'tax',
    district: 'delovoy',
    placeId: 'tax',
    get name() { return L('Налоговая инспекция'); },
    icon: '🏛️',
    minute: 12 * 60 + 30,
    grace: 15,
    lines: [{ kind: 'lunch', qty: 14, prefer: 'lunch' }],
    discount: 0,
    payDelay: 5,
  },
  accounting: {
    id: 'accounting',
    district: 'delovoy',
    placeId: 'accounting',
    get name() { return L('Бухгалтерия «Баланс»'); },
    icon: '📒',
    minute: 10 * 60 + 30,
    grace: 30,
    lines: [
      { kind: 'coffee', qty: 9 },
      { kind: 'snack', qty: 9 },
    ],
    discount: 0.15,
    payDelay: 0,
    rush: 2,
  },
  cowork: {
    id: 'cowork',
    district: 'delovoy',
    placeId: 'cowork',
    get name() { return L('Коворкинг «Улей»'); },
    icon: '💻',
    minute: 9 * 60 + 30,
    // Абонемент: участники ждать не любят
    grace: 5,
    lines: [{ kind: 'coffee', qty: 20 }],
    discount: 0,
    fixedPrice: 150,
    payDelay: 0,
    prepay: true,
  },
  institute: {
    id: 'institute',
    district: 'delovoy',
    placeId: 'school',
    get name() { return L('Институт экономики'); },
    icon: '🎓',
    minute: 8 * 60 + 30,
    grace: 15,
    lines: [{ kind: 'snack', qty: 30, prefer: 'syrniki' }],
    discount: 0.25,
    payDelay: 0,
  },
};

/** Сколько будних заказов оплачивают вперёд за раз */
export const PREPAY_DAYS = 5;

export const ORG_IDS = Object.keys(ORGS) as OrgId[];

/** Строка договора: какое блюдо из меню и по какой цене за порцию (цена закреплена при подписании) */
export interface OrgLine {
  itemId: string;
  name: string;
  qty: number;
  price: number;
  cost: number;
}

export interface OrgDeal {
  from: number;
  /** Сколько будних заказов осталось */
  left: number;
  lines: OrgLine[];
  done: number;
  missed: number;
  earned: number;
  /** Сколько заказов уже оплачено вперёд (абонемент) */
  prepaid?: number;
}

export interface OrgState {
  trust: number;
  deal: OrgDeal | null;
  /** До этого дня организация не обращается (отказ или расторжение) */
  ban: number;
  /** Деньги за отгруженное, которые придут в day */
  owed: { day: number; amount: number }[];
  /** Сколько раз продлевали — от этого растёт заказ */
  renewals: number;
}

export const newOrgState = (): OrgState => ({ trust: ORG.trust.start, deal: null, ban: 0, owed: [], renewals: 0 });

/** Неделя отчётности — каждая четвёртая неделя игры */
export const rushWeek = (day: number): boolean => Math.floor((day - 1) / 7) % 4 === 3;

/** Сколько порций в строке сегодня */
export function lineQty(def: OrgDef, line: OrgLine, day: number): number {
  return def.rush && rushWeek(day) ? Math.round(line.qty * def.rush) : line.qty;
}

/** Оплата за день по строкам (со скидкой), округлённо до 10 */
export function dayPay(def: OrgDef, lines: OrgLine[], day: number): number {
  const sum = lines.reduce((s, l) => s + l.price * lineQty(def, l, day), 0);
  return Math.round((sum * (1 - def.discount)) / 10) * 10;
}

export function dayCost(def: OrgDef, lines: OrgLine[], day: number): number {
  return Math.round(lines.reduce((s, l) => s + l.cost * lineQty(def, l, day), 0));
}
