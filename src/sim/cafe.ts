import { STAFF, type Avail, moodTarget, shiftPrice } from './staff';
import { Interior, type Layout, preset } from './interior';
import { hm, MINUTES_PER_DAY } from './clock';
import { CURRENCY, ECONOMY, EQUIPMENT, equipmentFor, PREMISES, type Currency, type EquipmentId, type Premises, type PremisesId } from './economy';
import type { AwareSource } from './marketing';
import { UPGRADE_EFFECT, type MilestoneId, type UpgradeId } from './milestones';
import { dishId, dishKind, dishPrep, isDish, MAX_OWN, validDish, type AddInId, type BaseId } from './dishes';
import { recipeCost, Stock, type IngredientId, type StockSave } from './stock';
import type { ResidentKind } from './residents';
import type { Weather } from './weather';

import { L, tr, localizedList } from './i18n';
export type ItemKind = 'coffee' | 'snack' | 'lunch' | 'tea' | 'bar';

export const KIND_TITLE: Record<ItemKind, string> = {
  get coffee() { return L('Кофе'); },
  get snack() { return L('Выпечка и перекус'); },
  get lunch() { return L('Обеды'); },
  get tea() { return L('Чай и напитки'); },
  get bar() { return L('Бар'); },
};

export interface MenuItem {
  id: string;
  name: string;
  kind: ItemKind;
  price: number;
  cost: number;
  /** Сезонная позиция: добавить в меню можно только в свой сезон */
  /** Сезонная позиция: новогодняя (по календарю игрока) или летняя (игровой год) */
  seasonal?: 'ny' | 'summer';
  /** Сейчас её сезон: жители берут охотнее (ставит Simulation, в сохранение не попадает) */
  festive?: boolean;
  /** Своя выпечка: продаётся только в пекарне */
  bakery?: boolean;
}

export type RejectReason =
  | 'not-open'
  | 'closed'
  | 'expensive'
  | 'off-route'
  | 'no-item'
  | 'queue'
  | 'no-time'
  | 'mood'
  | 'out-of-stock'
  | 'unaware'
  | 'rival'
  | 'taste'
  | 'no-staff'
  /** Компания коллег решила обедать в другом месте */
  | 'company';

export const REJECT_LABEL: Record<RejectReason, string> = {
  get 'not-open'() { return L('Заведение ещё не открыто'); },
  get closed() { return L('Закрыто'); },
  get expensive() { return L('Дорого'); },
  get 'off-route'() { return L('Не по пути'); },
  get 'no-item'() { return L('Нет нужного в меню'); },
  get queue() { return L('Очередь'); },
  get 'no-time'() { return L('Не дождался'); },
  get mood() { return L('Не сегодня'); },
  get 'out-of-stock'() { return L('Нет в наличии'); },
  get unaware() { return L('Не знает о заведении'); },
  get rival() { return L('Ушёл к конкуренту'); },
  get taste() { return L('Не\u00a0его вкус'); },
  get 'no-staff'() { return L('Некому обслужить'); },
  get company() { return L('Компания решила иначе'); },
};

/** Расход на продукты за день: продано по себестоимости + испортилось + продукты под заказ */
export function foodCost(r: Pick<DayReport, 'cogs' | 'writtenOff' | 'orderCost'>): number {
  return Math.round(r.cogs + r.writtenOff + (r.orderCost ?? 0));
}

/** Строка «Продукты» в отчёте: в старых отчётах (до food) итог считался по закупке — показываем её, чтобы сходилось */
export const foodLine = (r: Pick<DayReport, 'food' | 'purchases'>): number => r.food ?? r.purchases;

export interface DayReport {
  day: number;
  opened: boolean;
  /** Точка открыта, но этот день недели — выходной по часам работы */
  dayOff?: boolean;
  guests: number;
  revenue: number;
  /** Себестоимость проданного — для справки */
  cogs: number;
  /** Сколько заплатили поставщику за привезённое сегодня (движение денег, в итог дня не входит) */
  purchases: number;
  /** Продукты под заказ офиса — мимо склада, сразу в расход */
  orderCost?: number;
  /** Расход на продукты за день: себестоимость проданного + списания + продукты под заказ (в старых отчётах нет) */
  food?: number;
  /** Испортилось и выброшено, ₽ (уже оплачено при закупке) */
  writtenOff: number;
  writtenOffItems: Partial<Record<IngredientId, number>>;
  /** Вывеска, листовки, соцсети */
  marketing: number;
  /** Бесплатный кофе по карте лояльности, ₽ по меню */
  giveaways: number;
  newAware: Partial<Record<AwareSource, number>>;
  /** Сколько жителей знают о кафе к концу дня */
  awareCount: number;
  rent: number;
  utilities: number;
  wages: number;
  tax: number;
  profit: number;
  cashAfter: number;
  currency: Currency;
  /** Сколько раз жители хотели зайти (включая отказы) */
  wanted: number;
  missed: Partial<Record<RejectReason, number>>;
  /** Сели бы, но мест не было — взяли с собой */
  noSeat?: number;
  /** Сели в зале своего стиля */
  styleGuests?: number;
  /** Чего не нашли в меню: категория → сколько раз */
  missingKinds: Partial<Record<ItemKind, number>>;
  sold: Record<string, number>;
  /** Выручка и себестоимость по позициям — для аналитики за период (в старых отчётах нет) */
  revenueBy?: Record<string, number>;
  cogsBy?: Record<string, number>;
  weekday?: number;
  weather?: Weather;
  /** Прогноз на завтра */
  forecast?: Weather;
  // По часам 0–23. Необязательные — в старых сохранениях их нет.
  /** Обслужено гостей */
  servedHour?: number[];
  /** Минут «мест за стойкой» и сколько из них было занято — загрузка */
  capHour?: number[];
  usedHour?: number[];
  /** Минут работы бариста (без владельца) */
  staffHour?: number[];
  /** Ушедшие по причинам и часам */
  lostHour?: Partial<Record<RejectReason, number[]>>;
  /** Ушедшие по типам жителей и причинам */
  lostKind?: Partial<Record<ResidentKind, Partial<Record<RejectReason, number>>>>;
  /** Что игрок менял за этот день */
  changes?: Change[];
  /** Дозаказы сидящих гостей */
  extras?: number;
  /** Сколько гостей было у конкурента и шла ли у него акция */
  rivalGuests?: number;
  rivalPromo?: boolean;
  /** Новости о знакомых лицах: «Анна теперь в постоянных гостях» */
  news?: string[];
  /** Недовольные гости пожаловались знакомым (word.ts) */
  wordBad?: number;
  /** Новые жители вместо уехавших и сменившие работу (word.ts) */
  movedIn?: number;
  jobChanged?: number;
  /** Вехи, достигнутые в этот день */
  milestones?: MilestoneId[];
  /** Потрачено на улучшения — вложение, в прибыль дня не входит */
  invested?: number;
  /** Пришли за компанию с постоянными гостями */
  company?: number;
  /** Пекарня: сколько выпечки отвезла в свои точки за день */
  supplied?: number;
  /** Пекарня: хлеб в «Продукты» — сколько отвезли и сколько магазин продал (остальное вернули) */
  wholesale?: { qty: number; sold: number };
  /** Пекарня: печи не хватило — свои точки докупили столько у поставщика */
  ovenShort?: number;
  /** Пекарня: печи не хватило — в «Продукты» отвезли на столько меньше */
  wholesaleShort?: number;
  /** Пекарня, производство: сколько испекли за день (обе закладки) */
  baked?: number;
  /** Пекарня: закладка не испечена — некому печь (нет своего человека) */
  noBaker?: boolean;
  /** Пекарня: вчерашнее утром — сколько было, куда ушло и сколько продал магазин */
  old?: { qty: number; sold: number; to: 'shop' | 'trash' };
  /** Пекарня: дневной рейс в свои точки (13:00) */
  suppliedDay?: number;
  /** Свои люди другой вашей точки, которые узнали эту (sim/commute.ts) */
  chain?: number;
  /** Расходы на события: мастер, столик на празднике, угощение блогеру, доплата бариста */
  other?: number;
  /** Что случилось за день и что выбрали */
  events?: string[];
  /** Кредит: взяли, вернули тела долга, проценты (расход дня), штраф за просрочку */
  loanTaken?: number;
  loanPaid?: number;
  interest?: number;
  loanFine?: number;
}

/** Запись в истории изменений: «Капучино: 220 ₽ → 200 ₽» */
export interface Change {
  /** Минута дня, когда изменение сделано (последнее, если меняли несколько раз) */
  minute: number;
  /** По ключу повторные правки за день склеиваются: 220 → 210 → 200 становится 220 → 200 */
  key: string;
  text: string;
  from?: string;
  to: string;
  /** Когда вступит в силу, если не сразу */
  when?: string;
  /** Переключатель: показывать только итог, без «было → стало» */
  toggle?: boolean;
}

export const hours24 = (): number[] => new Array<number>(24).fill(0);

/** Всё, что кафе может продавать. Цена — стартовая, игрок меняет её сам.
 *  Для ИП из алкоголя доступны только пиво и сидр; вино и крепкое — с лицензией ООО (позже). */
export const CATALOG: readonly MenuItem[] = [
  { id: 'americano', get name() { return L('Американо'); }, kind: 'coffee', price: 150, cost: 30 },
  { id: 'cappuccino', get name() { return L('Капучино'); }, kind: 'coffee', price: 220, cost: 50 },
  { id: 'latte', get name() { return L('Латте'); }, kind: 'coffee', price: 230, cost: 55 },
  { id: 'raf', get name() { return L('Раф'); }, kind: 'coffee', price: 280, cost: 70 },
  { id: 'croissant', get name() { return L('Круассан'); }, kind: 'snack', price: 160, cost: 60 },
  { id: 'sandwich', get name() { return L('Сэндвич'); }, kind: 'snack', price: 250, cost: 100 },
  { id: 'syrniki', get name() { return L('Сырники'); }, kind: 'snack', price: 280, cost: 90 },
  { id: 'soup', get name() { return L('Суп дня'); }, kind: 'lunch', price: 250, cost: 80 },
  { id: 'lunch', get name() { return L('Бизнес-ланч'); }, kind: 'lunch', price: 390, cost: 160 },
  { id: 'tea', get name() { return L('Чай с пирогом'); }, kind: 'tea', price: 180, cost: 50 },
  { id: 'lemonade', get name() { return L('Лимонад'); }, kind: 'tea', price: 200, cost: 40 },
  { id: 'beer', get name() { return L('Пиво'); }, kind: 'bar', price: 300, cost: 110 },
  { id: 'cider', get name() { return L('Сидр'); }, kind: 'bar', price: 320, cost: 120 },
  // Пекарня: из утренней партии своей выпечки
  { id: 'bread', get name() { return L('Хлеб с\u00a0печи'); }, kind: 'snack', price: 110, cost: 25, bakery: true },
  { id: 'bun', get name() { return L('Булочка с\u00a0корицей'); }, kind: 'snack', price: 150, cost: 25, bakery: true },
  { id: 'pie', get name() { return L('Пирожок с\u00a0капустой'); }, kind: 'snack', price: 100, cost: 25, bakery: true },
  // Новогодний сезон
  { id: 'cocoa', get name() { return L('Какао с\u00a0маршмеллоу'); }, kind: 'coffee', price: 220, cost: 35, seasonal: 'ny' },
  { id: 'mulled', get name() { return L('Безалкогольный глинтвейн'); }, kind: 'tea', price: 210, cost: 30, seasonal: 'ny' },
  { id: 'gingerbread', get name() { return L('Имбирное печенье'); }, kind: 'snack', price: 150, cost: 32, seasonal: 'ny' },
  // Летнее меню (игровой год, calendar.ts): июнь — август
  { id: 'iced-latte', get name() { return L('Айс-латте'); }, kind: 'coffee', price: 240, cost: 60, seasonal: 'summer' },
  { id: 'icecream', get name() { return L('Мороженое с\u00a0ягодами'); }, kind: 'snack', price: 190, cost: 55, seasonal: 'summer' },
  { id: 'okroshka', get name() { return L('Окрошка'); }, kind: 'lunch', price: 300, cost: 90, seasonal: 'summer' },
];

/** Стартовое меню — то, что можно продавать без доп. оборудования */
export const DEFAULT_MENU_IDS = ['americano', 'cappuccino', 'latte', 'croissant', 'tea'];
export const MAX_MENU = 8;
export const MAX_QUEUE = 6;
/** На сколько каждая категория меню сверх трёх замедляет обслуживание */
export const MENU_SLOWDOWN = 0.25;

/**
 * Специализация: в меню не больше maxKinds категорий — точку знают как «ту самую кофейню».
 * Кто хочет её категорию, заходит охотнее (pull), днём (peakFrom…peakTo) руки набиты — обслуживание быстрее
 * (speed), а довольный гость чаще советует (word). Широкое меню остаётся сильным, но не во всём.
 */
export const SPECIALTY = { maxKinds: 3, pull: 0.35, speed: 0.8, peakFrom: 7 * 60, peakTo: 20 * 60, word: 1 } as const;

/** Категория позиции каталога или своего блюда */
export function kindOf(id: string): ItemKind {
  const k = CATALOG.find((m) => m.id === id)?.kind ?? dishKind(id);
  if (!k) throw new Error(`Нет позиции ${id}`);
  return k;
}

/** Порядок в меню: по категориям каталога, свои блюда — в конце своей категории */
const KIND_ORDER: ItemKind[] = ['coffee', 'snack', 'lunch', 'tea', 'bar'];
const menuOrder = (id: string): number => {
  const i = CATALOG.findIndex((c) => c.id === id);
  return KIND_ORDER.indexOf(kindOf(id)) * 100 + (i >= 0 ? i : 99);
};

/** Display label by stable recipe/catalog id; never rename stored/custom menu items. */
export function menuItemLabel(item: Pick<MenuItem, 'id' | 'name'>): string {
  return CATALOG.find(m => m.id === item.id)?.name ?? item.name;
}

const catalogItem = (id: string): MenuItem => {
  const it = CATALOG.find((m) => m.id === id);
  if (!it) throw new Error(`Нет позиции ${id} в каталоге`);
  return { ...it, cost: recipeCost(id) };
};

/** Часы работы в один день недели. closeAt может быть больше 24:00 — через полночь; openAt + 24 ч — круглосуточно. */
export interface DayHours {
  openAt: number;
  closeAt: number;
}

/** Ночные часы для надбавки +20 % */
export const isNightMinute = (m: number): boolean => m >= hm(22) || m < hm(6);

export type Contract = 'shift' | 'hourly';

/** График бариста: дни недели (0 — понедельник) и, для почасового, окно в течение дня */
export interface StaffSchedule {
  days: boolean[];
  /** Минута дня начала и конца окна. to может быть больше 24:00 — работа через полночь */
  from: number;
  to: number;
  /** Почасовой: свои часы в отдельные дни недели; null или нет — обычные from–to */
  windows?: (StaffWindow | null)[];
}

export interface StaffWindow {
  from: number;
  to: number;
}

/** Окно почасового в день недели: null — выходной */
export function windowOn(s: StaffSchedule, weekday: number): StaffWindow | null {
  const wd = ((weekday % 7) + 7) % 7;
  if (!s.days[wd]) return null;
  return s.windows?.[wd] ?? { from: s.from, to: s.to };
}

/** Окно в рамках суток: начало раньше конца, не дольше 24 часов */
export const validWindow = (w: StaffWindow): boolean => w.to > w.from && w.to - w.from <= MINUTES_PER_DAY;

/** Бариста: на смене (фикс за до 12 часов с открытия) или почасово (платим за часы в окне графика) */
export interface Barista {
  id: number;
  contract: Contract;
  schedule: StaffSchedule;
  /** Разовое «вызвать/отпустить» — только на один календарный день */
  override: { day: number; on: boolean } | null;
  /** Сменный: выходит ли он в текущую смену (по графику на день её начала) */
  shiftActive: boolean;
  /** Сменный: сколько минут отработано в текущей смене */
  shiftMinutes: number;
  /** Сменный: оплачена ли текущая смена */
  shiftPaid: boolean;
  // ——— Человек (staff.ts). Нет residentId — безымянный бариста из старой версии: всё как раньше ———
  residentId?: number;
  name?: string;
  /** Скорость (1 — как раньше) и ставка ₽/ч */
  skill?: number;
  rate?: number;
  avail?: Avail;
  /** Отработанных дней — опыт */
  xp?: number;
  /** Дней подряд без выходного */
  streak?: number;
  mood?: number;
  /** Выходил ли сегодня (для опыта и усталости) */
  workedToday?: boolean;
}

export const ALL_DAYS = (): boolean[] => new Array<boolean>(7).fill(true);

const DAY_SHORT = localizedList(() => [L('Пн'), L('Вт'), L('Ср'), L('Чт'), L('Пт'), L('Сб'), L('Вс')]);
const clock = (m: number): string =>
  `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

/** Свои часы владельца одной строкой: «Пн–Пт 08:00–10:00» или «нет» */
export function ownerShiftText(s: StaffSchedule | null): string {
  return s && s.days.some(Boolean) ? `${daysText(s.days)} ${clock(s.from)}–${clock(s.to)}` : L('нет');
}

/** «каждый день», «Пн–Пт», «Сб–Вс», «Пн, Ср, Пт», «не выходит» */
export function daysText(days: boolean[]): string {
  const on = days.map((d, i) => (d ? i : -1)).filter((i) => i >= 0);
  if (on.length === 7) return L('каждый день');
  if (on.length === 0) return L('не выходит');
  const run = on.every((d, i) => i === 0 || d === on[i - 1] + 1);
  if (run && on.length >= 3) return `${DAY_SHORT[on[0]]}–${DAY_SHORT[on.at(-1)!]}`;
  return on.map((i) => DAY_SHORT[i]).join(', ');
}

/** «08:00–20:00», «круглосуточно», «выходной» */
export function dayHoursText(h: DayHours | null): string {
  if (!h) return L('выходной');
  if (h.closeAt - h.openAt >= MINUTES_PER_DAY) return L('круглосуточно');
  return `${clock(h.openAt)}–${clock(h.closeAt)}`;
}

/** Неделя одной строкой: «Пн–Пт 08:00–20:00, Сб–Вс 10:00–22:00» — подряд идущие одинаковые дни склеиваются */
export function weekHoursText(week: (DayHours | null)[]): string {
  const texts = week.map(dayHoursText);
  if (texts.every((t) => t === texts[0])) return texts[0] === L('выходной') ? L('выходной всю неделю') : tr`каждый день ${texts[0]}`;
  const parts: string[] = [];
  for (let i = 0; i < 7; ) {
    let j = i;
    while (j + 1 < 7 && texts[j + 1] === texts[i]) j++;
    const days = j === i ? DAY_SHORT[i] : j === i + 1 ? `${DAY_SHORT[i]}, ${DAY_SHORT[j]}` : `${DAY_SHORT[i]}–${DAY_SHORT[j]}`;
    parts.push(`${days} ${texts[i]}`);
    i = j + 1;
  }
  return parts.join(', ');
}

export function scheduleText(b: Barista): string {
  const s = b.schedule;
  const days = daysText(s.days);
  if (b.contract === 'shift') return days;
  const texts = s.days.map((_, wd) => {
    const w = windowOn(s, wd);
    return w ? `${clock(w.from)}–${clock(w.to)}` : null;
  });
  const on = texts.filter((t): t is string => t !== null);
  if (on.length === 0 || on.every((t) => t === on[0])) return on.length ? `${days}, ${on[0]}` : days;
  // Разные часы: «Пн–Пт 08:00–16:00, Сб 10:00–18:00»
  const parts: string[] = [];
  for (let i = 0; i < 7; ) {
    let j = i;
    while (j + 1 < 7 && texts[j + 1] === texts[i]) j++;
    if (texts[i]) parts.push(`${j === i ? DAY_SHORT[i] : j === i + 1 ? `${DAY_SHORT[i]}, ${DAY_SHORT[j]}` : `${DAY_SHORT[i]}–${DAY_SHORT[j]}`} ${texts[i]}`);
    i = j + 1;
  }
  return parts.join(', ');
}

interface Slot {
  residentId: number;
  itemId: string;
  left: number;
}

export interface Sale {
  residentId: number;
  itemId: string;
  price: number;
}

export interface TickResult {
  sales: Sale[];
  /** Заказ не из чего приготовить — гость уходит */
  failed: number[];
}

/** Вечерняя уценка своей выпечки: с from (минута дня) дешевле на off */
export interface Markdown {
  from: number;
  off: number;
}

/** Уценка по умолчанию при открытии пекарни */
export const MARKDOWN_DEFAULT: Markdown = { from: 19 * 60, off: 0.3 };

/** Absent for legacy venues: never attribute their next sale to a first guest. */
export interface OpeningStory {
  day: number;
  first?: { day: number; residentId: number; itemId: string; price: number };
  result?: { title: string; revenue: number; profit: number };
}

export interface CafeSave {
  openingStory?: OpeningStory;
  opened: boolean;
  /** Вечерняя уценка своей выпечки (пекарня) */
  markdown?: Markdown | null;
  /** Пекарня возит выпечку в свои точки */
  supply?: boolean;
  /** Пекарня: сколько хлеба каждое утро везёт в «Продукты» */
  wholesale?: number;
  premisesId?: PremisesId;
  menu: MenuItem[];
  openAt: number;
  closeAt: number;
  /** Часы по дням недели (0 — понедельник), null — выходной. Старые сохранения — без них. */
  week?: (DayHours | null)[];
  staff: Barista[];
  nextStaffId: number;
  queue: { residentId: number; itemId: string }[];
  slots: Slot[];
  retired: MenuItem[];
  today: DayReport;
  wagesToday: number;
  lastPaidMinute: number;
  stock: StockSave;
  upgrades?: UpgradeId[];
  equipment?: EquipmentId[];
  /** Зал: что стоит на каких местах */
  interior?: Layout;
  prepUntil?: number;
  /** Название, которое дал игрок */
  name?: string | null;
  /** Сколько минут владелец уже простоял за стойкой с открытия */
  ownerMinutes?: number;
  /** Часы, когда владелец встаёт за стойку вместе с персоналом */
  ownerShift?: StaffSchedule | null;
  /** Свои блюда — и те, что сейчас в меню, и убранные */
  own?: MenuItem[];
}

/** Самое длинное название заведения — чтобы влезало в шапку и подпись на карте */
export const CAFE_NAME_MAX = 24;
/** Самое длинное название своего блюда */
export const DISH_NAME_MAX = 32;

/** Состояние кафе игрока */
export class Cafe {
  openingStory?: OpeningStory;
  opened = false;
  /** Где игрок открылся: формат начинается с помещения */
  premisesId: PremisesId = 'cafe';
  menu: MenuItem[] = DEFAULT_MENU_IDS.map(catalogItem);
  /** Часы по дням недели (0 — понедельник), null — выходной */
  week: (DayHours | null)[] = Array.from({ length: 7 }, () => ({ openAt: hm(7), closeAt: hm(19) }));
  staff: Barista[] = [];
  readonly stock = new Stock();
  /** Купленные улучшения */
  upgrades: UpgradeId[] = [];
  /** Купленное оборудование под категории меню */
  equipment: EquipmentId[] = [];
  /** Мебель и декор в зале */
  /** Зал: у бистро свой — обеденный, с раздачей */
  readonly interior = new Interior(() => (this.premisesId === 'bistro' ? 'bistro' : 'cafe'));
  /** Своё название; null — «Твоё кафе» / «Твой киоск» по помещению */
  customName: string | null = null;
  /** Пекарня: с какой минуты и на сколько дешевле своя выпечка вечером; null — не уценивать */
  markdown: Markdown | null = null;
  /** Пекарня: возить выпечку в свои кафе, киоск и бистро вместо поставщика */
  supply = true;
  /** Пекарня: сколько хлеба каждое утро везти в магазин «Продукты» (0 — не возить) */
  wholesale = 0;
  /** Временное замедление (сломалась одна из двух кофемашин) — выставляет симуляция */
  serviceFactor = 1;
  /** Сколько минут владелец простоял за стойкой с открытия: дольше ECONOMY.ownerHours не может */
  ownerMinutes = 0;
  /** Владелец стоит в другой точке: здесь за стойкой только бариста */
  ownerAway = false;
  /**
   * Свои часы владельца: когда он встаёт за стойку вместе с персоналом (утренний пик и т.п.).
   * Без них владелец работает, только когда никого из персонала нет. null — своих часов нет
   */
  ownerShift: StaffSchedule | null = null;
  /** До этой минуты дня стойка занята большим заказом и новых гостей не берёт */
  prepUntil = -1;
  /** Цена в момент продажи (счастливые часы) — подставляет симуляция */
  pricing: (price: number, minute: number) => number = (p) => p;
  nextStaffId = 1;
  /** Календарный день и день недели — их выставляет симуляция */
  day = 1;
  weekday = 0;
  /** Текущая минута дня — для «кто сейчас за стойкой» */
  private nowMinute = 0;
  readonly queue: { residentId: number; itemId: string }[] = [];
  private slots: Slot[] = [];
  /** Цены позиций, убранных из меню, — чтобы дообслужить уже сделанные заказы */
  private retired = new Map<string, MenuItem>();
  /** Свои блюда игрока: название и цена; рецепт — в id */
  own: MenuItem[] = [];

  // Счётчики текущего дня
  today = Cafe.emptyDay(1);
  private wagesToday = 0;
  private lastPaidMinute = -1;

  toJSON(): CafeSave {
    return {
      openingStory: this.openingStory,
      opened: this.opened,
      premisesId: this.premisesId,
      menu: this.menu,
      openAt: this.openAt,
      closeAt: this.closeAt,
      week: this.week,
      staff: this.staff,
      nextStaffId: this.nextStaffId,
      queue: this.queue,
      slots: this.slots,
      retired: [...this.retired.values()],
      today: this.today,
      wagesToday: this.wagesToday,
      lastPaidMinute: this.lastPaidMinute,
      stock: this.stock.toJSON(),
      upgrades: this.upgrades,
      equipment: this.equipment,
      interior: this.interior.toJSON(),
      prepUntil: this.prepUntil,
      name: this.customName,
      own: this.own,
      markdown: this.markdown,
      supply: this.supply,
      wholesale: this.wholesale,
      ownerMinutes: this.ownerMinutes,
      ownerShift: this.ownerShift,
    };
  }

  load(d: CafeSave): void {
    this.openingStory = d.openingStory;
    this.opened = d.opened;
    this.premisesId = d.premisesId ?? 'cafe';
    this.menu = d.menu;
    this.week = d.week ? d.week.map((h) => (h ? { ...h } : null)) : Array.from({ length: 7 }, () => ({ openAt: d.openAt, closeAt: d.closeAt }));
    // Сохранения до графиков: почасовой работал, пока его не отпустят
    this.staff = d.staff.map((raw) => {
      const b = raw as Barista & { onDuty?: boolean };
      if (!b.schedule) {
        const on = b.onDuty !== false;
        b.schedule = { days: new Array<boolean>(7).fill(b.contract === 'shift' || on), from: d.openAt, to: d.closeAt };
        b.override = null;
        b.shiftActive = true;
      }
      delete b.onDuty;
      return b;
    });
    this.nextStaffId = d.nextStaffId;
    this.queue.splice(0, this.queue.length, ...d.queue);
    this.slots = d.slots;
    this.retired = new Map(d.retired.map((m) => [m.id, m]));
    this.today = d.today;
    this.wagesToday = d.wagesToday;
    this.lastPaidMinute = d.lastPaidMinute;
    this.ownerMinutes = d.ownerMinutes ?? 0;
    this.ownerShift = d.ownerShift ?? null;
    this.stock.load(d.stock);
    this.upgrades = [...(d.upgrades ?? [])];
    // Сохранения до оборудования: что уже продаётся — то оборудование и стоит
    this.equipment = d.equipment
      ? [...d.equipment]
      : [...new Set(this.menu.map((m) => equipmentFor(m.kind)).filter((e): e is EquipmentId => !!e))];
    this.interior.load(d.interior);
    // Сохранения до зала: открытое кафе получает «Стандарт», купленный «Уютный интерьер» — комплектацию «Уют»
    if (d.interior === undefined && this.opened && this.premisesId === 'cafe') {
      this.interior.load(preset(this.upgrades.includes('interior') ? 'cozy' : 'standard').layout);
    }
    // Сохранения до своего зала бистро: там стояла мебель кафе — ставим «Стандарт» бистро
    if (this.opened && this.premisesId === 'bistro' && !this.interior.seats) this.interior.load(preset('standard', 'bistro').layout);
    this.prepUntil = d.prepUntil ?? -1;
    this.customName = d.name ?? null;
    // Блюдо в меню и в списке своих — один объект: цена меняется в обоих местах
    this.markdown = d.markdown ?? null;
    this.supply = d.supply ?? true;
    this.wholesale = d.wholesale ?? 0;
    this.own = (d.own ?? []).map((o) => this.menu.find((m) => m.id === o.id) ?? this.retired.get(o.id) ?? o);
    this.stock.shelfBonus = this.has('showcase') ? UPGRADE_EFFECT.showcaseShelfDays : 0;
  }

  /** Как заведение подписано в интерфейсе и на карте */
  get title(): string {
    return this.customName ?? this.premises.mine;
  }

  /** Переименовать: лишние пробелы убираются, пустое название возвращает стандартное */
  rename(name: string): void {
    const clean = name.replace(/\s+/g, ' ').trim().slice(0, CAFE_NAME_MAX);
    this.customName = clean || null;
  }

  has(id: UpgradeId): boolean {
    return this.upgrades.includes(id);
  }

  static emptyDay(day: number): DayReport {
    return {
      day,
      opened: false,
      guests: 0,
      revenue: 0,
      cogs: 0,
      purchases: 0,
      writtenOff: 0,
      writtenOffItems: {},
      marketing: 0,
      giveaways: 0,
      newAware: {},
      awareCount: 0,
      rent: 0,
      utilities: 0,
      wages: 0,
      tax: 0,
      profit: 0,
      cashAfter: 0,
      currency: CURRENCY,
      wanted: 0,
      missed: {},
      missingKinds: {},
      sold: {},
      servedHour: hours24(),
      capHour: hours24(),
      usedHour: hours24(),
      staffHour: hours24(),
      lostHour: {},
      lostKind: {},
      changes: [],
      extras: 0,
    };
  }

  /** Часы в день недели; null — выходной */
  hoursOn(weekday: number): DayHours | null {
    return this.week[((weekday % 7) + 7) % 7];
  }

  /** Сегодняшние часы, а в выходной — ближайшего рабочего дня */
  private get shownHours(): DayHours {
    for (let i = 0; i < 7; i++) {
      const h = this.hoursOn(this.weekday + i);
      if (h) return h;
    }
    return { openAt: hm(7), closeAt: hm(19) };
  }

  /** Открытие сегодня (в выходной — ближайшего рабочего дня) */
  get openAt(): number {
    return this.shownHours.openAt;
  }

  get closeAt(): number {
    return this.shownHours.closeAt;
  }

  /** Одинаковые часы всю неделю, без выходных */
  get sameEveryDay(): boolean {
    const [a] = this.week;
    return !!a && this.week.every((h) => h && h.openAt === a.openAt && h.closeAt === a.closeAt);
  }

  /** Сегодня работаем круглосуточно */
  get allDay(): boolean {
    const h = this.hoursOn(this.weekday);
    return !!h && h.closeAt - h.openAt >= MINUTES_PER_DAY;
  }

  /** Сегодня выходной */
  get dayOff(): boolean {
    return !this.hoursOn(this.weekday);
  }

  /** Открыто ли в эту минуту сегодняшнего дня: по часам сегодня и хвосту вчерашней ночи */
  isOpenAt(minute: number): boolean {
    if (!this.opened) return false;
    const m = ((minute % MINUTES_PER_DAY) + MINUTES_PER_DAY) % MINUTES_PER_DAY;
    const today = this.hoursOn(this.weekday);
    if (today && (today.closeAt - today.openAt >= MINUTES_PER_DAY || (m >= today.openAt && m < today.closeAt))) return true;
    const yesterday = this.hoursOn(this.weekday - 1);
    return !!yesterday && yesterday.closeAt > MINUTES_PER_DAY && m < yesterday.closeAt - MINUTES_PER_DAY;
  }

  /** Когда откроемся в следующий раз: через сколько дней (0 — сегодня) и во сколько */
  nextOpening(minute: number): { inDays: number; at: number } | null {
    const m = ((minute % MINUTES_PER_DAY) + MINUTES_PER_DAY) % MINUTES_PER_DAY;
    for (let i = 0; i < 8; i++) {
      const h = this.hoursOn(this.weekday + i);
      if (h && (i > 0 || h.openAt > m)) return { inDays: i, at: h.openAt };
    }
    return null;
  }

  item(id: string): MenuItem {
    const it = this.menu.find((m) => m.id === id) ?? this.retired.get(id);
    if (!it) throw new Error(`Нет позиции ${id}`);
    return it;
  }

  /** Выручка и себестоимость по позиции за день */
  countItem(id: string, revenue: number, cost: number): void {
    const t = this.today;
    (t.revenueBy ??= {})[id] = (t.revenueBy[id] ?? 0) + revenue;
    (t.cogsBy ??= {})[id] = (t.cogsBy[id] ?? 0) + cost;
  }

  /** Цена позиции сейчас: счастливые часы (pricing), а своя выпечка вечером — с уценкой */
  priceAt(it: MenuItem, minute: number): number {
    const base = this.pricing(it.price, minute);
    const md = this.markdown;
    if (!md || !CATALOG.find((c) => c.id === it.id)?.bakery || minute % MINUTES_PER_DAY < md.from) return base;
    return Math.max(10, Math.round((base * (1 - md.off)) / 10) * 10);
  }

  /** Дозаказ гостя, который уже сидит: вторая кружка, выпечка к кофе. Гостем второй раз не считается. */
  sellExtra(itemId: string, minute: number): number {
    if (!this.hasItem(itemId) || !this.stock.canMake(itemId)) return 0;
    const it = this.item(itemId);
    this.stock.use(it.id);
    const price = this.priceAt(it, minute);
    this.today.revenue += price;
    this.today.cogs += it.cost;
    this.today.sold[it.id] = (this.today.sold[it.id] ?? 0) + 1;
    this.countItem(it.id, price, it.cost);
    this.today.extras = (this.today.extras ?? 0) + 1;
    return price;
  }

  /** Аренда по договору (lease.ts); нет договора — цена помещения */
  leaseRent: number | null = null;

  /** Держишь за собой свободное помещение (slot.ts): сколько это стоит в день */
  holdRent = 0;

  /** Аренда в день: своя по договору и, если держишь, свободное помещение */
  get rentPerDay(): number {
    return (this.leaseRent ?? this.premises.rentPerDay) + this.holdRent;
  }

  /** Коммуналка за день при текущих часах работы */
  get utilitiesPerDay(): number {
    return this.utilitiesOn(this.weekday);
  }

  /** Коммуналка в день недели: база всегда, свет и вода — за часы работы */
  utilitiesOn(weekday: number): number {
    const h = this.hoursOn(weekday);
    const hours = h ? Math.min(MINUTES_PER_DAY, h.closeAt - h.openAt) / 60 : 0;
    const perHour = this.premises.utilitiesPerHour + this.equipment.reduce((sum, e) => sum + EQUIPMENT[e].utilitiesPerHour, 0);
    return Math.round(this.premises.utilitiesPerDay + perHour * hours);
  }

  get premises(): Premises {
    return PREMISES[this.premisesId];
  }

  /** Помещается ли позиция в это помещение (в киоске нет кухни и бара) */
  fits(id: string): boolean {
    // Своя выпечка — только там, где печь
    if (CATALOG.find((c) => c.id === id)?.bakery && this.premisesId !== 'bakery') return false;
    return this.premises.kinds.includes(kindOf(id));
  }

  hasItem(id: string): boolean {
    return this.menu.some((m) => m.id === id);
  }

  /** Какого оборудования не хватает для позиции (null — всё есть) */
  missingEquipment(id: string): EquipmentId | null {
    const need = equipmentFor(kindOf(id));
    return need && !this.equipment.includes(need) ? need : null;
  }

  addItem(id: string): boolean {
    if (this.hasItem(id) || this.menu.length >= MAX_MENU || !this.fits(id) || this.missingEquipment(id)) return false;
    const own = this.own.find((m) => m.id === id);
    if (isDish(id) && !own) return false;
    const it = own ?? this.retired.get(id) ?? catalogItem(id);
    this.retired.delete(id);
    // Держим порядок каталога — так меню читается по категориям
    this.menu.push(it);
    this.menu.sort((a, b) => menuOrder(a.id) - menuOrder(b.id));
    return true;
  }

  /**
   * Придумать своё блюдо и сразу поставить в меню. null — нельзя: не подходит основа и добавки,
   * такое блюдо уже есть, своих блюд уже два, нет места в меню или оборудования.
   */
  createDish(baseId: BaseId, addIns: AddInId[], name: string, price: number): MenuItem | null {
    if (!validDish(baseId, addIns)) return null;
    const id = dishId(baseId, addIns);
    if (this.own.some((m) => m.id === id) || this.own.length >= MAX_OWN) return null;
    if (this.menu.length >= MAX_MENU || !this.fits(id) || this.missingEquipment(id)) return null;
    const clean = name.replace(/\s+/g, ' ').trim().slice(0, DISH_NAME_MAX);
    const item: MenuItem = { id, name: clean || id, kind: kindOf(id), price: Math.max(10, Math.round(price / 10) * 10), cost: recipeCost(id) };
    this.own.push(item);
    this.addItem(id);
    return item;
  }

  /** Забыть своё блюдо: освобождает место под новое */
  deleteDish(id: string): boolean {
    const i = this.own.findIndex((m) => m.id === id);
    if (i < 0) return false;
    if (this.hasItem(id) && !this.removeItem(id)) return false;
    this.own.splice(i, 1);
    return true;
  }

  /** Лишние минуты на приготовление позиции (свои блюда с добавками готовятся дольше) */
  prepOf(id: string): number {
    return dishPrep(id);
  }

  removeItem(id: string): boolean {
    if (this.menu.length <= 1) return false;
    const i = this.menu.findIndex((m) => m.id === id);
    if (i < 0) return false;
    this.retired.set(id, this.menu[i]);
    this.menu.splice(i, 1);
    return true;
  }

  hire(contract: Contract, person?: Pick<Barista, 'residentId' | 'name' | 'skill' | 'rate' | 'avail'>): Barista | null {
    if (this.staff.length >= this.premises.maxBaristas) return null;
    // По умолчанию — каждый день; почасовой — на все часы работы кафе, игрок сужает окно до пиков
    const b: Barista = {
      id: this.nextStaffId++,
      contract,
      schedule: { days: ALL_DAYS(), from: this.openAt, to: this.closeAt },
      override: null,
      shiftActive: true,
      shiftMinutes: 0,
      shiftPaid: false,
    };
    if (person?.residentId !== undefined) Object.assign(b, person, { xp: 0, streak: 0, mood: STAFF.mood.start });
    this.staff.push(b);
    return b;
  }

  setSchedule(id: number, schedule: StaffSchedule): void {
    const b = this.staff.find((s) => s.id === id);
    if (!b) return;
    b.schedule = { days: [...schedule.days], from: schedule.from, to: schedule.to };
    if (schedule.windows?.some(Boolean)) b.schedule.windows = schedule.windows.map((w) => (w ? { ...w } : null));
    // Сменный, которому сегодня выходной по новому графику, на смену не выходит (если ещё не начал)
    if (b.contract === 'shift' && !b.shiftPaid) b.shiftActive = b.schedule.days[this.weekday];
  }

  /** По графику ли бариста сейчас (без учёта разового вызова) */
  scheduledNow(b: Barista, minute = this.nowMinute): boolean {
    const m = Math.floor(minute);
    const today = windowOn(b.schedule, this.weekday);
    if (today && m >= today.from && m < Math.min(today.to, MINUTES_PER_DAY)) return true;
    // Хвост окна после полуночи — по графику вчерашнего дня
    const yesterday = windowOn(b.schedule, this.weekday - 1);
    return !!yesterday && yesterday.to > MINUTES_PER_DAY && m < yesterday.to - MINUTES_PER_DAY;
  }

  fire(id: number): void {
    this.staff = this.staff.filter((b) => b.id !== id);
  }

  /** Разово вызвать или отпустить почасового — до конца календарного дня, график не меняется */
  setOnDuty(id: number, onDuty: boolean): void {
    const b = this.staff.find((s) => s.id === id);
    if (b?.contract !== 'hourly') return;
    b.override = onDuty === this.scheduledNow(b) ? null : { day: this.day, on: onDuty };
  }

  /** Работает ли бариста прямо сейчас (при открытом кафе) */
  isWorking(b: Barista): boolean {
    // Разовое решение на сегодня — вызвать почасового или отпустить любого (отгул)
    if (b.override && b.override.day === this.day && !b.override.on) return false;
    // Человек свободен не всегда: студент в будни после пар, пенсионер до вечера
    if (!this.availableNow(b)) return false;
    if (b.contract === 'shift') return b.shiftActive && b.shiftMinutes < ECONOMY.shiftHours * 60;
    if (b.override && b.override.day === this.day) return b.override.on;
    return this.scheduledNow(b);
  }

  /** Может ли человек работать в эту минуту (студент — после пар, пенсионер — до вечера) */
  availableNow(b: Barista, minute = this.nowMinute): boolean {
    const a = b.avail;
    if (!a) return true;
    const m = Math.floor(minute) % MINUTES_PER_DAY;
    if (a.weekdayFrom !== undefined && this.weekday < 5 && m < a.weekdayFrom) return false;
    if (a.to !== undefined && m >= a.to) return false;
    return true;
  }

  /** Устал: STAFF.tiredStreak дней подряд без выходного */
  isTired(b: Barista): boolean {
    return (b.streak ?? 0) >= STAFF.tiredStreak;
  }

  /** Скорость человека сейчас: своя + опыт, усталость отнимает */
  staffSpeed(b: Barista): number {
    if (b.residentId === undefined) return 1;
    const skill = (b.skill ?? 1) + Math.min(STAFF.xpMax, (b.xp ?? 0) * STAFF.xpPerDay);
    return skill * (this.isTired(b) ? STAFF.tiredSpeed : 1);
  }

  /** Ставка в час (безымянный — рыночная из экономики) */
  staffRate(b: Barista): number {
    return b.rate ?? ECONOMY.baristaWagePerHour;
  }

  /** Конец дня у персонала: опыт за отработанный день, серия без выходных, настроение */
  endStaffDay(): void {
    for (const b of this.staff) {
      if (b.residentId === undefined) continue;
      if (b.workedToday) {
        b.xp = (b.xp ?? 0) + 1;
        b.streak = (b.streak ?? 0) + 1;
      } else b.streak = 0;
      b.workedToday = false;
      const mood = b.mood ?? STAFF.mood.start;
      b.mood = Math.round(mood + (moodTarget(this.staffRate(b), this.isTired(b)) - mood) * STAFF.mood.toward);
    }
  }

  /** Сколько бариста сейчас за стойкой */
  get baristas(): number {
    return this.staff.filter((b) => this.isWorking(b)).length;
  }

  /** Минут на одного гостя у одного «места за стойкой» */
  get serviceMinutes(): number {
    // Средняя скорость тех, кто за стойкой: быстрый бариста обслуживает за меньшее время
    const working = this.staff.filter((b) => this.isWorking(b));
    const speed = working.length ? working.reduce((a, b) => a + this.staffSpeed(b), 0) / working.length : 1;
    const base = this.baristas > 0 ? 2 / speed : 4;
    const terminal = this.has('terminal') ? UPGRADE_EFFECT.terminalService : 1;
    return (this.has('machine') ? base * UPGRADE_EFFECT.machineService : base) * terminal * this.serviceFactor * this.menuSlowdown;
  }

  /** Специализация: категории меню, если их не больше SPECIALTY.maxKinds; иначе null */
  get specialty(): Set<ItemKind> | null {
    const kinds = new Set(this.menu.map((m) => m.kind));
    return kinds.size > 0 && kinds.size <= SPECIALTY.maxKinds ? kinds : null;
  }

  /** Широкое меню медленнее готовить: каждая категория сверх трёх — +MENU_SLOWDOWN ко времени на гостя */
  get menuSlowdown(): number {
    const categories = new Set(this.menu.map((m) => m.kind)).size;
    return 1 + MENU_SLOWDOWN * Math.max(0, categories - 3);
  }

  /** Владелец отстоял своё за день */
  get ownerTired(): boolean {
    return this.ownerAway || this.ownerMinutes >= ECONOMY.ownerHours * 60;
  }

  /** Своё окно владельца сейчас (как у почасового бариста, с хвостом после полуночи) */
  ownerScheduledNow(minute = this.nowMinute): boolean {
    const s = this.ownerShift;
    if (!s) return false;
    const m = Math.floor(minute);
    const today = windowOn(s, this.weekday);
    if (today && m >= today.from && m < Math.min(today.to, MINUTES_PER_DAY)) return true;
    const yesterday = windowOn(s, this.weekday - 1);
    return !!yesterday && yesterday.to > MINUTES_PER_DAY && m < yesterday.to - MINUTES_PER_DAY;
  }

  /** Владелец за стойкой: когда никого из персонала нет или в свои часы — пока не отстоял свои ECONOMY.ownerHours */
  get ownerAtCounter(): boolean {
    return !this.ownerTired && (this.baristas === 0 || this.ownerScheduledNow());
  }

  /** Сейчас за стойкой никого: бариста нет, а владелец уже отработал свои часы */
  get unstaffed(): boolean {
    return this.counters === 0;
  }

  get counters(): number {
    return this.baristas + (this.ownerAtCounter ? 1 : 0);
  }

  get busy(): number {
    return this.slots.length + this.queue.length;
  }

  join(residentId: number, itemId: string): boolean {
    if (this.queue.length >= MAX_QUEUE) return false;
    this.queue.push({ residentId, itemId });
    return true;
  }

  /** Убрать гостя из очереди (ушёл по своим делам). true — если был в очереди и не обслужен. */
  leave(residentId: number): boolean {
    const qi = this.queue.findIndex((q) => q.residentId === residentId);
    if (qi >= 0) {
      this.queue.splice(qi, 1);
      return true;
    }
    const si = this.slots.findIndex((s) => s.residentId === residentId);
    if (si >= 0) {
      this.slots.splice(si, 1);
      return true;
    }
    return false;
  }

  /** Обслуживание и зарплата за dt минут. Возвращает продажи и сорванные заказы. */
  tick(dt: number, minute: number): TickResult {
    const result: TickResult = { sales: [], failed: [] };
    this.nowMinute = minute;
    if (!this.isOpenAt(minute)) return result;
    this.payStaff(minute);

    while (minute >= this.prepUntil && this.slots.length < this.counters && this.queue.length > 0) {
      const q = this.queue.shift()!;
      // Обеды в бистро — с раздачи: быстрее, чем готовить у стойки
      const k = kindOf(q.itemId) === 'lunch' ? (this.premises.lunchService ?? 1) : 1;
      this.slots.push({ ...q, left: (this.serviceMinutes + this.prepOf(q.itemId) * this.serviceFactor) * k });
    }
    // Загрузка стойки по часам — для отчёта «когда было тесно, а когда пусто»
    const t = this.today;
    const h = Math.floor(minute / 60) % 24;
    (t.capHour ??= hours24())[h] += this.counters * dt;
    (t.usedHour ??= hours24())[h] += Math.min(this.slots.length, this.counters) * dt;
    (t.staffHour ??= hours24())[h] += this.baristas * dt;
    for (const s of this.slots) s.left -= dt;
    const done = this.slots.filter((s) => s.left <= 0);
    this.slots = this.slots.filter((s) => s.left > 0);
    for (const s of done) {
      const it = this.item(s.itemId);
      if (!this.stock.canMake(it.id)) {
        result.failed.push(s.residentId);
        continue;
      }
      this.stock.use(it.id);
      this.today.guests += 1;
      const price = this.priceAt(it, minute);
      this.today.revenue += price;
      this.today.cogs += it.cost;
      this.today.sold[it.id] = (this.today.sold[it.id] ?? 0) + 1;
      this.countItem(it.id, price, it.cost);
      (this.today.servedHour ??= hours24())[h] += 1;
      result.sales.push({ residentId: s.residentId, itemId: it.id, price });
    }
    return result;
  }

  /** Зарплата за прошедшую минуту. Смена оплачивается целиком в первую минуту, ночью — надбавка. */
  private payStaff(minute: number): void {
    const whole = Math.floor(minute);
    if (whole === this.lastPaidMinute) return;
    this.lastPaidMinute = whole;
    // Новая смена начинается с открытием кафе
    const todayHours = this.hoursOn(this.weekday);
    if (todayHours && whole === todayHours.openAt % MINUTES_PER_DAY) {
      for (const b of this.staff) {
        b.shiftMinutes = 0;
        b.shiftPaid = false;
        b.shiftActive = b.schedule.days[this.weekday];
      }
      this.ownerMinutes = 0;
    }
    // Владелец за стойкой (один или в свои часы вместе с персоналом) — пока не отработал свои часы
    if (this.ownerAtCounter) this.ownerMinutes += 1;
    const night = isNightMinute(whole) ? ECONOMY.nightBonus : 0;
    const shiftHourly = ECONOMY.shiftWage / (ECONOMY.shiftHours * 60);
    for (const b of this.staff) {
      if (!this.isWorking(b)) continue;
      b.workedToday = true;
      // Смена — у человека своя цена: дороже ставка, дороже смена
      const k = this.staffRate(b) / ECONOMY.baristaWagePerHour;
      if (b.contract === 'hourly') {
        this.wagesToday += (this.staffRate(b) * (1 + night)) / 60;
      } else {
        if (!b.shiftPaid) {
          this.wagesToday += shiftPrice(ECONOMY.shiftWage, this.staffRate(b), ECONOMY.baristaWagePerHour);
          b.shiftPaid = true;
        }
        this.wagesToday += shiftHourly * k * night;
        b.shiftMinutes += 1;
      }
    }
  }

  /** Сколько уже начислено бариста сегодня */
  get wagesSoFar(): number {
    return Math.round(this.wagesToday);
  }

  /** Все, кто не обслужен к закрытию */
  flush(): number[] {
    const ids = [...this.slots.map((s) => s.residentId), ...this.queue.map((q) => q.residentId)];
    this.slots = [];
    this.queue.length = 0;
    return ids;
  }

  /** Итог дня: расходы, налог. Возвращает отчёт; счётчики начинаются заново. */
  closeDay(nextDay: number): DayReport {
    const r = this.today;
    if (this.opened) {
      r.opened = true;
      if (this.dayOff) r.dayOff = true;
      r.rent = this.rentPerDay;
      r.utilities = this.utilitiesPerDay;
      r.wages = Math.round(this.wagesToday);
      r.tax = Math.round(r.revenue * ECONOMY.taxRate);
    }
    // Итог дня считается по себестоимости проданного, а не по закупке: заказ на склад — вложение,
    // а не потеря, иначе день привоза продуктов выглядит провалом
    r.food = foodCost(r);
    r.profit = r.revenue - r.food - r.rent - r.utilities - r.wages - r.tax - r.marketing - (r.other ?? 0);
    this.today = Cafe.emptyDay(nextDay);
    this.wagesToday = 0;
    this.prepUntil = -1;
    return r;
  }
}
