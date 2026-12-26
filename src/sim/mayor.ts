// Мэрия: раз в 14 дней жители района голосуют, что улучшить на улице (GDD, «Глубина», решение 9.12).
// Три проекта, три дня голосования, решающий голос игрока, пять дней стройки — и улица чуть меняется:
// одна настройка спроса и предметы на карте. Улучшенная улица дорожает: аренда со следующего срока выше.
import { L } from './i18n';
import type { WantKind } from './demand';
import type { Resident, ResidentKind } from './residents';
import type { WeatherKind } from './weather';
import type { DistrictId } from './world';

/** Здание мэрии на карте делового квартала (бывший БЦ «Восток») */
export const CITY_HALL = 'bc-east';

export type ProjectId = 'flowers' | 'lights' | 'yard' | 'fair' | 'green' | 'trees' | 'bikes';

export interface Project {
  id: ProjectId;
  name: string;
  /** Что изменится — для карточки голосования */
  pitch: string;
  districts: DistrictId[];
  /** Насколько нравится жителю этого вида (0…1); кого нет в списке — 0,3 */
  appeal: Partial<Record<ResidentKind, number>>;
}

export const PROJECTS: Record<ProjectId, Project> = {
  flowers: {
    id: 'flowers',
    get name() { return L('Клумбы вдоль улицы'); },
    get pitch() { return L('Прохожие идут медленнее и чаще замечают вывески'); },
    districts: ['klenovaya', 'delovoy'],
    appeal: { pensioner: 0.8, remote: 0.6, office: 0.4 },
  },
  lights: {
    id: 'lights',
    get name() { return L('Фонари и скамейки'); },
    get pitch() { return L('Вечером на улице светлее: после 17:00 люди чаще куда-нибудь заходят'); },
    districts: ['klenovaya', 'delovoy'],
    appeal: { youth: 0.8, nightworker: 0.9, student: 0.6, office: 0.5 },
  },
  yard: {
    id: 'yard',
    get name() { return L('Детская площадка во дворе'); },
    get pitch() { return L('Днём во дворе больше пенсионеров и родителей, они чаще выходят что-нибудь взять'); },
    districts: ['klenovaya'],
    appeal: { pensioner: 0.9, remote: 0.7 },
  },
  green: {
    id: 'green',
    get name() { return L('Зелёная площадь'); },
    get pitch() { return L('Деревья и кадки на площади: офисные чаще выходят на обед'); },
    districts: ['delovoy'],
    appeal: { office: 0.8, student: 0.5 },
  },
  trees: {
    id: 'trees',
    get name() { return L('Аллея деревьев'); },
    get pitch() { return L('В тени и под кронами в дождь, снег и жару люди чаще выходят из дома'); },
    districts: ['klenovaya', 'delovoy'],
    appeal: { pensioner: 0.7, remote: 0.6, office: 0.5 },
  },
  bikes: {
    id: 'bikes',
    get name() { return L('Велопарковка у метро'); },
    get pitch() { return L('Студентам и молодёжи удобнее: заходят чаще'); },
    districts: ['klenovaya', 'delovoy'],
    appeal: { student: 0.9, youth: 0.8 },
  },
  fair: {
    id: 'fair',
    get name() { return L('Ярмарка выходного дня'); },
    get pitch() { return L('По выходным на улице больше людей и желаний'); },
    districts: ['klenovaya', 'delovoy'],
    appeal: { student: 0.7, youth: 0.7, remote: 0.5, office: 0.4 },
  },
};

export const MAYOR = {
  /** Первое голосование — когда улица уже знакома */
  firstDay: 18,
  /** Раз во сколько дней мэрия спрашивает жителей */
  every: 14,
  voteDays: 3,
  buildDays: 5,
  /** Сколько проектов в бюллетене */
  ballot: 3,
  /** Голос игрока — столько от числа голосующих: решает близкую гонку, единодушие не перебивает */
  playerShare: 0.15,
  /** Насколько дорожает аренда со следующего срока после каждого улучшения */
  rentRise: 0.015,
  /** Эффекты */
  noticeBoost: 1.2,
  eveningBoost: 1.1,
  eveningFrom: 17 * 60,
  yardBoost: 1.15,
  fairBoost: 1.15,
  greenLunch: 1.15,
  treesBoost: 1.15,
  bikesBoost: 1.15,
} as const;

export interface CivicState {
  /** Сделанные улучшения: проект и день, когда открылось */
  done: { id: ProjectId; day: number }[];
  /** Идёт голосование */
  vote: { projects: ProjectId[]; from: number; until: number; player?: ProjectId } | null;
  /** Идёт стройка победителя */
  build: { id: ProjectId; until: number; votes: number; share: number } | null;
  /** Когда следующее голосование */
  next: number;
}

export const newCivic = (): CivicState => ({ done: [], vote: null, build: null, next: MAYOR.firstDay });

/** Стабильное число 0…1 для пары (житель, проект) — каждый житель голосует по-своему, без генератора */
export function hash01(seed: number, id: number, salt: number): number {
  let h = (seed * 2654435761 + id * 40503 + salt * 2246822519) >>> 0;
  h ^= h >>> 15;
  h = Math.imul(h, 2246822507) >>> 0;
  h ^= h >>> 13;
  h = Math.imul(h, 3266489909) >>> 0;
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

const salt = (p: ProjectId): number => Object.keys(PROJECTS).indexOf(p) + 1;

/** Кто голосует: живёт на улице или работает здесь (не пересадочные и не гости района) */
export const isVoter = (r: Resident): boolean =>
  r.kind !== 'passenger' && r.kind !== 'visitor' && !r.commute && (r.homeId !== 'metro' || (r.workId !== null && r.workId !== 'metro' && r.workId !== 'bus'));

/** За что голосует житель: вкус вида + своё мнение */
export function choiceOf(seed: number, r: Resident, projects: ProjectId[]): ProjectId {
  let best = projects[0];
  let score = -1;
  for (const p of projects) {
    const s = (PROJECTS[p].appeal[r.kind] ?? 0.3) + 0.5 * hash01(seed, r.id, salt(p));
    if (s > score) {
      score = s;
      best = p;
    }
  }
  return best;
}

/** В какой из дней голосования житель приходит голосовать (0…voteDays−1) */
export const voteDayOf = (seed: number, r: Resident): number => Math.floor(hash01(seed, r.id, 77) * MAYOR.voteDays);

export interface Tally {
  votes: Record<string, number>;
  /** Проголосовали жители (без игрока) и сколько всего голосующих */
  cast: number;
  voters: number;
  /** Сколько весит голос игрока */
  player: number;
}

/** Подсчёт на этот день голосования: жители приходят постепенно, голос игрока — сразу */
export function tally(seed: number, residents: Resident[], vote: NonNullable<CivicState['vote']>, day: number, final = false): Tally {
  const votes: Record<string, number> = Object.fromEntries(vote.projects.map((p) => [p, 0]));
  let cast = 0;
  let voters = 0;
  for (const r of residents) {
    if (!isVoter(r)) continue;
    voters += 1;
    if (!final && vote.from + voteDayOf(seed, r) > day) continue;
    votes[choiceOf(seed + vote.from, r, vote.projects)] += 1;
    cast += 1;
  }
  const player = Math.round(voters * MAYOR.playerShare);
  // Пока жители приходят, голос игрока считается в той же доле — проценты не скачут; в итоге — целиком
  if (vote.player) votes[vote.player] += final ? player : Math.round((player * cast) / Math.max(1, voters));
  return { votes, cast, voters, player };
}

/** Победитель: больше голосов; при равенстве — тот, что раньше в бюллетене */
export function winner(t: Tally, projects: ProjectId[]): ProjectId {
  return projects.reduce((a, b) => (t.votes[b] > t.votes[a] ? b : a));
}

/** Что можно предложить району: ещё не сделанное */
export function ballotFor(district: DistrictId, done: ProjectId[], pick: (list: ProjectId[]) => ProjectId[]): ProjectId[] {
  const open = (Object.keys(PROJECTS) as ProjectId[]).filter((p) => PROJECTS[p].districts.includes(district) && !done.includes(p));
  return open.length <= MAYOR.ballot ? open : pick(open).slice(0, MAYOR.ballot);
}

/** Множители желаний от сделанных улучшений (demand.ts, rollWant) */
export function civicBoost(
  done: Set<ProjectId>,
  r: Resident,
  minute: number,
  weekend: boolean,
  weather: WeatherKind = 'sunny',
): Partial<Record<WantKind, number>> | undefined {
  if (!done.size) return undefined;
  let all = 1;
  if (done.has('trees') && (weather === 'rain' || weather === 'snow' || weather === 'hot')) all *= MAYOR.treesBoost;
  if (done.has('bikes') && (r.kind === 'student' || r.kind === 'youth')) all *= MAYOR.bikesBoost;
  if (done.has('lights') && minute >= MAYOR.eveningFrom) all *= MAYOR.eveningBoost;
  if (done.has('fair') && weekend) all *= MAYOR.fairBoost;
  if (done.has('yard') && (r.kind === 'pensioner' || r.kind === 'remote') && minute < MAYOR.eveningFrom) all *= MAYOR.yardBoost;
  const lunch = done.has('green') && !weekend && r.kind === 'office' ? MAYOR.greenLunch : 1;
  if (all === 1 && lunch === 1) return undefined;
  return { coffee: all, snack: all, tea: all, bar: all, lunch: all * lunch };
}
