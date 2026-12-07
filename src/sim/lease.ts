// Аренда как договор (GDD, часть 2, «Дорожная карта», пункт 1).
// Срок выбирает игрок: помесячно (4 недели, цена пересматривается при продлении) или на 12 недель
// по фиксированной цене со скидкой. Пересмотр — только при продлении, не чаще раза за срок.
// На Кленовой хозяин улицы — человек, с ним можно поторговаться; в Деловом квартале помещения городские:
// цена растёт по правилу, без торга.
import { L } from './i18n';
import type { DistrictId } from './world';

export type LeaseTerm = 'month' | 'long';

export const LEASE = {
  days: { month: 28, long: 84 } as Record<LeaseTerm, number>,
  /** Долгий договор дешевле */
  longDiscount: 0.1,
  /** Рост при продлении — не больше */
  maxRise: 0.15,
  /** Хозяин улицы: рост от оживлённости — доля «своих» жителей района × этот множитель */
  riseByLoyal: 0.6,
  /** Город индексирует по правилу */
  cityRise: 0.06,
  /** За столько дней до конца срока — разговор о продлении */
  noticeDays: 7,
  /** Торг: шанс уступки; удалось — рост вдвое меньше, нет — хозяин обиделся (+5 %) */
  haggleChance: 0.55,
  haggleFail: 0.05,
} as const;

export interface Lease {
  /** Аренда в день, ₽ — что платишь */
  rent: number;
  /** Цена без скидки за долгий срок: от неё считается следующий пересмотр */
  base: number;
  term: LeaseTerm;
  /** Первый день договора и день, с которого нужен новый */
  from: number;
  until: number;
}

/** Договор в симуляции: плюс отметка, что о продлении уже говорили, и о чём договорились.
 * owned — помещение выкуплено: аренды нет, rent — налог на имущество в день */
export interface LeaseState extends Lease {
  asked?: boolean;
  next?: { term: LeaseTerm; rise: number };
  owned?: { price: number; from: number };
}

/** Выкуп помещения (дорожная карта, пункт 4) */
export const BUYOUT = {
  /** Цена — столько дней аренды по нынешней цене без скидки */
  rentDays: 100,
  /** Налог на имущество в день — доля прежней аренды (без скидки) */
  taxShare: 0.15,
  /** Выкупить можно после первого срока аренды — хозяин должен тебя узнать */
  afterDays: 28,
  /** Продать обратно — доля цены */
  resale: 0.8,
} as const;

/** Сколько стоит выкупить помещение */
export const buyoutPrice = (l: Lease): number => Math.round((l.base * BUYOUT.rentDays) / 1000) * 1000;
/** Налог на имущество в день: от аренды, которую платил бы сейчас */
export const propertyTax = (base: number): number => Math.round((base * BUYOUT.taxShare) / 10) * 10;

export interface Landlord {
  name: string;
  /** Человек — можно торговаться; город — нет */
  person: boolean;
}

export function landlord(district: DistrictId): Landlord {
  return district === 'klenovaya'
    ? { name: L('Борис Ильич Ковалёв'), person: true }
    : { name: L('Городское имущество'), person: false };
}

/** Насколько поднимут аренду при продлении: хозяин улицы — от оживлённости, город — по правилу */
export function leaseRise(district: DistrictId, loyalShare: number): number {
  if (!landlord(district).person) return LEASE.cityRise;
  return Math.min(LEASE.maxRise, Math.max(0, loyalShare * LEASE.riseByLoyal));
}

const r10 = (x: number) => Math.round(x / 10) * 10;

/** Договор на новый срок: цена без скидки растёт на rise, долгий — со скидкой */
export function renewLease(old: Lease, rise: number, term: LeaseTerm, day: number): Lease {
  const base = r10(old.base * (1 + rise));
  return { base, rent: term === 'long' ? r10(base * (1 - LEASE.longDiscount)) : base, term, from: day, until: day + LEASE.days[term] };
}

export function newLease(rent: number, day: number): Lease {
  return { base: rent, rent, term: 'month', from: day, until: day + LEASE.days.month };
}
