import { L } from './i18n';
// Маркетинг: о кафе сначала надо узнать. Каналы, сарафан и акции.

export type AwareSource = 'start' | 'walk' | 'flyers' | 'social' | 'word';

export const AWARE_LABEL: Record<AwareSource, string> = {
  get start() { return L('Соседи с открытия'); },
  get walk() { return L('Заметили, проходя мимо'); },
  get flyers() { return L('Листовки у метро'); },
  get social() { return L('Соцсети'); },
  get word() { return L('Сарафан — рассказали знакомые'); },
};

export const MARKETING = {
  signCost: 20_000,
  flyersPerDay: 1_500,
  socialCampaign: 10_000,
  socialDays: 7,
  /** Шанс заметить кафе, проходя мимо: без вывески и с ней */
  noticeBase: 0.12,
  noticeWithSign: 0.35,
  /** Первые дни после открытия — ленточка «Мы открылись»: новое место замечают почти все */
  openingDays: 3,
  noticeOpening: 0.6,
  /** Об открытии слышали и не соседи: объявление в подъезде, разговоры на улице */
  openingHeard: 0.25,
  /** Шанс взять листовку у метро */
  flyerChance: 0.25,
  /** В день соцсетей узнаёт молодёжь и студенты / остальные */
  socialYoung: 0.3,
  socialOther: 0.08,
  /** Постоянный гость рассказывает знакомому */
  wordChance: 0.15,
  /** Каждый N-й кофе по карте — бесплатно */
  loyaltyEvery: 6,
} as const;

export interface HappyHours {
  from: number;
  to: number;
  /** 0.1 = −10 % */
  discount: number;
}

export class Marketing {
  sign = false;
  flyers = false;
  socialDaysLeft = 0;
  happy: HappyHours | null = null;
  loyaltyCard = false;

  isHappy(minute: number): boolean {
    const h = this.happy;
    return !!h && minute >= h.from && minute < h.to;
  }

  /** Цена с учётом счастливых часов */
  priceAt(price: number, minute: number): number {
    return this.isHappy(minute) ? Math.round(price * (1 - this.happy!.discount)) : price;
  }
}
