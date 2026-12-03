// Персонал — люди (GDD, часть 2, «Глубина в двух районах», направление 2).
// Кандидаты в бариста — настоящие жители района: у каждого своя скорость, ставка и часы, когда он может работать.
// Нанятый ходит к тебе на работу по карте, набирается опыта, устаёт без выходных, а недовольного переманивает конкурент.
// Безымянные бариста из старых сохранений работают как раньше: скорость 1, ставка рынка, без усталости и настроения.
import { hm } from './clock';
import { L } from './i18n';
import { Rng } from './rng';
import type { ResidentKind } from './residents';

export const STAFF = {
  /** Сколько кандидатов показываем при найме */
  candidates: 3,
  /** Кто может пойти в бариста: у них есть свободное время */
  kinds: ['student', 'youth', 'pensioner', 'remote'] as ResidentKind[],
  /** Скорость: множитель к обслуживанию гостя (1 — как раньше) */
  skill: { min: 0.8, max: 1.3 },
  /** Рыночная ставка, ₽/ч: от неё считается и смена, и настроение */
  market: 300,
  rate: { min: 250, max: 400 },
  /** Опыт: +1 % скорости за отработанный день, до +30 % */
  xpPerDay: 0.01,
  xpMax: 0.3,
  /** Столько дней подряд без выходного — устал: скорость −20 % */
  tiredStreak: 6,
  tiredSpeed: 0.8,
  mood: {
    start: 70,
    /** Каждый вечер настроение сдвигается к цели на эту долю */
    toward: 0.25,
    /** Усталость отнимает от цели */
    tired: 25,
    /** Ниже — конкурент может переманить (шанс за утро) */
    poachBelow: 50,
    poachChance: 0.25,
    /** Прибавка, чтобы остался: к ставке и к настроению */
    raise: 0.15,
    raiseMood: 25,
  },
  /** «Свой» бариста: после стольких визитов подряд к одному человеку гость считает его своим */
  tieVisits: 3,
  /** Свой на смене — визит привязывает чуть сильнее */
  tieBonus: 0.03,
  /** Ушёл к конкуренту: доля своих гостей, которые идут за ним, и на сколько дней их тянет туда */
  followShare: 0.5,
  followDays: 14,
  followLoss: 0.15,
  /** Остальные просто скучают: минус к привязанности */
  missLoss: 0.05,
  /** Студент в будни свободен только после пар, пенсионер — до вечера */
  studentFrom: hm(14),
  pensionerTo: hm(16),
} as const;

/** Когда человек может работать: в будни не раньше weekdayFrom, каждый день не позже to */
export interface Avail {
  weekdayFrom?: number;
  to?: number;
}

export interface Candidate {
  residentId: number;
  name: string;
  kind: ResidentKind;
  skill: number;
  rate: number;
  avail?: Avail;
}

/** Характер кандидата — из seed и номера жителя: один и тот же человек всегда одинаково быстрый и одинаково просит */
export function candidateTraits(seed: number, residentId: number, kind: ResidentKind): Pick<Candidate, 'skill' | 'rate' | 'avail'> {
  const rng = new Rng((seed * 2654435761 + residentId * 97 + 13) >>> 0);
  const skill = Math.round((STAFF.skill.min + rng.next() * (STAFF.skill.max - STAFF.skill.min)) * 100) / 100;
  // Ставка растёт со скоростью, но не строго: бывают недорогие толковые и дорогие медленные
  const k = (skill - STAFF.skill.min) / (STAFF.skill.max - STAFF.skill.min);
  const mix = Math.min(1, Math.max(0, 0.7 * k + 0.3 * rng.next()));
  const rate = Math.round((STAFF.rate.min + mix * (STAFF.rate.max - STAFF.rate.min)) / 10) * 10;
  const avail: Avail | undefined =
    kind === 'student' ? { weekdayFrom: STAFF.studentFrom } : kind === 'pensioner' ? { to: STAFF.pensionerTo } : undefined;
  return { skill, rate, avail };
}

/** Медленный / обычный / быстрый — для карточки кандидата */
export function skillLabel(skill: number, female = false): string {
  if (female) return skill >= 1.15 ? L('быстрая') : skill <= 0.92 ? L('неспешная') : L('обычная');
  return skill >= 1.15 ? L('быстрый') : skill <= 0.92 ? L('неспешный') : L('обычный');
}

/** Настроение словами */
export function moodLabel(mood: number, female = false): string {
  if (mood >= 70) return female ? L('довольна') : L('доволен');
  if (mood >= STAFF.mood.poachBelow) return L('настроение так себе');
  return female ? L('недовольна') : L('недоволен');
}

/** Цена смены человека: рыночная смена × его ставка / рыночная, до 10 ₽ */
export function shiftPrice(shiftWage: number, rate: number, market: number): number {
  return Math.round((shiftWage * rate) / market / 10) * 10;
}

/** Цель настроения: ставка против рынка и усталость */
export function moodTarget(rate: number, tired: boolean): number {
  return Math.max(0, Math.min(100, STAFF.mood.start + (rate / STAFF.market - 1) * 100 - (tired ? STAFF.mood.tired : 0)));
}
