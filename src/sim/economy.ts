import { getLang, L } from './i18n';
// Экономика: все суммы — целые рубли с кодом валюты (GDD: валюта у каждой суммы).
export type Currency = 'RUB';

export const CURRENCY: Currency = 'RUB';

export const ECONOMY = {
  startCash: 350_000,
  cafeOpeningCost: 80_000,
  /** 48 000 ₽ в месяц → списывается каждый игровой день */
  rentPerDay: 1_600,
  utilitiesPerDay: 500,
  /** Бариста почасово. Ночью (22:00–6:00) — с надбавкой, как по ТК */
  baristaWagePerHour: 300,
  /** Бариста на смене: фикс за смену до 12 часов с открытия кафе */
  shiftWage: 2_500,
  shiftHours: 12,
  nightBonus: 0.2,
  maxBaristas: 2,
  /** Сколько часов в день владелец может сам стоять за стойкой (без бариста) */
  ownerHours: 12,
  /** УСН «доходы» */
  taxRate: 0.06,
  /** Столько дней подряд в минусе — банкротство */
  bankruptDays: 3,
  priceStep: 10,
} as const;

/** В английской версии деньги показываем в долларах: суммы ÷50 (капучино 150 ₽ → $3.00). Баланс не меняется — это только вывод */
export const USD_PER_RUB = 1 / 50;

export function formatMoney(amount: number, currency: Currency = CURRENCY): string {
  const sign = amount < 0 ? '−' : '';
  if (getLang() === 'en' && currency === 'RUB') {
    const usd = Math.abs(amount) * USD_PER_RUB;
    const cents = Math.round(usd * 100);
    // Мелкие суммы — с центами ($3.00), крупные и круглые — без ($7,000)
    const whole = usd >= 1000 || (cents % 100 === 0 && usd >= 100);
    const text = whole
      ? Math.round(usd).toLocaleString('en-US')
      : (cents / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    return `${sign}$${text}`;
  }
  const abs = Math.abs(Math.round(amount))
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, getLang() === 'ru' ? ' ' : ',');
  return `${sign}${abs} ${currency === 'RUB' ? '₽' : currency}`;
}

export type PremisesId = 'cafe' | 'kiosk' | 'bistro' | 'bakery';

/** Помещения под бизнес: формат начинается с места */
export interface Premises {
  id: PremisesId;
  /** Место на карте */
  placeId: string;
  name: string;
  /** «Твоё кафе», «Твой киоск» */
  mine: string;
  about: string;
  rentPerDay: number;
  /** Коммуналка: база в день плюс за каждый час работы — свет, отопление, вода */
  utilitiesPerDay: number;
  utilitiesPerHour: number;
  openingCost: number;
  /** Можно ли сидеть: без мест всё навынос, дозаказов нет */
  seats: boolean;
  /** Какие категории меню помещаются */
  kinds: readonly ('coffee' | 'snack' | 'lunch' | 'tea' | 'bar')[];
  maxBaristas: number;
  /** Район: открыть можно только там */
  district: 'klenovaya' | 'delovoy';
  /** Оборудование, которое уже стоит в помещении */
  equipped?: readonly EquipmentId[];
  /** Обеды на раздаче: во столько раз быстрее, чем у стойки */
  lunchService?: number;
  /** С чего начинается меню при открытии */
  starterMenu?: readonly string[];
  /** В выходные район пустой: по умолчанию закрыто в субботу и воскресенье */
  weekendsOff?: boolean;
}

export const PREMISES: Record<PremisesId, Premises> = {
  cafe: {
    id: 'cafe',
    placeId: 'cafe',
    get name() { return L('Кафе'); },
    get mine() { return L('Твоё кафе'); },
    get about() { return L('30\u00a0м² с\u00a0залом на\u00a0первой линии. Любое меню, гости сидят и\u00a0дозаказывают'); },
    rentPerDay: ECONOMY.rentPerDay,
    utilitiesPerDay: 200,
    utilitiesPerHour: 30,
    openingCost: ECONOMY.cafeOpeningCost,
    seats: true,
    kinds: ['coffee', 'snack', 'lunch', 'tea', 'bar'],
    maxBaristas: ECONOMY.maxBaristas,
    district: 'klenovaya',
  },
  kiosk: {
    id: 'kiosk',
    placeId: 'kiosk',
    get name() { return L('Киоск у\u00a0метро'); },
    get mine() { return L('Твой киоск'); },
    get about() { return L('8\u00a0м² прямо у\u00a0выхода из\u00a0метро. Только навынос: кофе, выпечка, чай, без\u00a0кухни и\u00a0бара'); },
    rentPerDay: 1_100,
    utilitiesPerDay: 100,
    utilitiesPerHour: 15,
    openingCost: 40_000,
    seats: false,
    kinds: ['coffee', 'snack', 'tea'],
    maxBaristas: 1,
    district: 'klenovaya',
  },
  bistro: {
    id: 'bistro',
    placeId: 'bistro',
    get name() { return L('Бистро'); },
    get mine() { return L('Твоё бистро'); },
    get about() { return L('45\u00a0м² в\u00a0деловом квартале: кухня уже стоит, обеды идут с\u00a0раздачи вдвое быстрее. Без\u00a0бара\u00a0— после\u00a019:00 квартал пустеет'); },
    rentPerDay: 3_000,
    utilitiesPerDay: 300,
    utilitiesPerHour: 40,
    openingCost: 150_000,
    seats: true,
    kinds: ['coffee', 'snack', 'lunch', 'tea'],
    maxBaristas: 3,
    district: 'delovoy',
    equipped: ['stove'],
    lunchService: 0.5,
    starterMenu: ['americano', 'cappuccino', 'croissant', 'soup', 'lunch', 'tea'],
    weekendsOff: true,
  },
  // Вторая точка на\u00a0Кленовой: пекарня на\u00a0Садовой. Печёт сама каждое утро — дешевле поставщика, но непроданное к ночи списывается
  bakery: {
    id: 'bakery',
    placeId: 'premises-2',
    get name() { return L('Пекарня на\u00a0Садовой'); },
    get mine() { return L('Твоя пекарня'); },
    get about() { return L('20\u00a0м² с\u00a0печью на\u00a0Садовой. Каждое утро печёшь партию: хлеб, булочки, пирожки\u00a0— втрое дешевле поставщика, но к\u00a0ночи непроданное списывается. Кофе и\u00a0чай навынос'); },
    rentPerDay: 700,
    utilitiesPerDay: 150,
    utilitiesPerHour: 20,
    openingCost: 70_000,
    seats: false,
    kinds: ['coffee', 'snack', 'tea'],
    maxBaristas: 1,
    district: 'klenovaya',
    starterMenu: ['bread', 'bun', 'pie', 'americano', 'tea'],
  },
};

export type EquipmentId = 'stove' | 'tap';

/** Оборудование под категорию меню: без плиты нет обедов, без крана — пива и сидра.
 *  Кофемашина, витрина и чайник входят в открытие. Покупается один раз, дальше — свет и вода за часы работы. */
export interface Equipment {
  id: EquipmentId;
  name: string;
  /** Какие категории меню открывает */
  kinds: readonly ('lunch' | 'bar')[];
  cost: number;
  /** Сколько прибавляет к коммуналке за час работы */
  utilitiesPerHour: number;
}

export const EQUIPMENT: Record<EquipmentId, Equipment> = {
  stove: { id: 'stove', get name() { return L('Плита и\u00a0вытяжка'); }, kinds: ['lunch'], cost: 25_000, utilitiesPerHour: 12 },
  tap: { id: 'tap', get name() { return L('Пивной кран и\u00a0холодильник'); }, kinds: ['bar'], cost: 20_000, utilitiesPerHour: 6 },
};

/** Какое оборудование нужно для категории (null — входит в открытие) */
export function equipmentFor(kind: string): EquipmentId | null {
  const e = Object.values(EQUIPMENT).find((x) => (x.kinds as readonly string[]).includes(kind));
  return e ? e.id : null;
}
