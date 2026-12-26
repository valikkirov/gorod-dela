// Календарь сезонов (дорожная карта, пункт 5): игровой год. Месяц — игровая неделя (7 дней),
// год — 84 дня, около 3,5 часа игры. Игра начинается в апреле: до лета две недели.
// Новый год и конкурс остаются по настоящему календарю игрока (holiday.ts).
import { L, localizedList } from './i18n';

export type Season = 'spring' | 'summer' | 'autumn' | 'winter';

export const CALENDAR = {
  /** Дней в игровом месяце: ровно неделя — месяц всегда начинается с понедельника */
  monthDays: 7,
  /** Первый день игры — 1 апреля (месяцы с нуля: 3 — апрель) */
  startMonth: 3,
  /** Каникулы института: июль и август */
  holidayMonths: [6, 7] as readonly number[],
} as const;

/** Летняя веранда у точки с залом: работает в июне — августе, кроме дождя */
export const VERANDA = {
  cost: 25_000,
  /** Мест на веранде */
  seats: 6,
  /** Летом с открытой верандой чаще хочется посидеть */
  sitWant: 1.1,
} as const;

export const MONTHS = localizedList(() => [
  L('январь'),
  L('февраль'),
  L('март'),
  L('апрель'),
  L('май'),
  L('июнь'),
  L('июль'),
  L('август'),
  L('сентябрь'),
  L('октябрь'),
  L('ноябрь'),
  L('декабрь'),
] as const);

export const SEASON_NAME: Record<Season, string> = {
  get spring() { return L('весна'); },
  get summer() { return L('лето'); },
  get autumn() { return L('осень'); },
  get winter() { return L('зима'); },
};

export const SEASON_ICON: Record<Season, string> = { spring: '🌱', summer: '☀️', autumn: '🍂', winter: '❄️' };

/** Месяц игрового дня (день с 1): 0 — январь … 11 — декабрь */
export function monthOf(day: number): number {
  return (CALENDAR.startMonth + Math.floor((Math.max(1, day) - 1) / CALENDAR.monthDays)) % 12;
}

export function seasonOfMonth(month: number): Season {
  if (month === 11 || month <= 1) return 'winter';
  if (month <= 4) return 'spring';
  if (month <= 7) return 'summer';
  return 'autumn';
}

export const seasonOf = (day: number): Season => seasonOfMonth(monthOf(day));

/** Каникулы института */
export const isStudyBreak = (day: number): boolean => CALENDAR.holidayMonths.includes(monthOf(day));

/** Сколько дней до начала следующего месяца с таким сезоном (0 — уже он) */
export function daysUntil(day: number, season: Season): number {
  for (let d = 0; d < 12 * CALENDAR.monthDays; d++) if (seasonOf(day + d) === season) return d;
  return 0;
}
