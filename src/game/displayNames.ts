import { getLang, L } from '../sim/i18n';
import { isFemale, NAMES_EN, NAMES_RU, type Resident } from '../sim/residents';
import { heroOf } from '../sim/regulars';

const heroKeys = { marina: 'Марина Орлова', lesha: 'Лёша Ковалёв', zinaida: 'Зинаида Петровна', architect: 'Валентин Киров' } as const;
const ruFirst = [...NAMES_RU.first, ...NAMES_RU.spareFirst];
const enFirst = [...NAMES_EN.first, ...NAMES_EN.spareFirst];
const ruLast = [...NAMES_RU.last, ...NAMES_RU.spareLast];
const enLast = [...NAMES_EN.last, ...NAMES_EN.spareLast];

export function personLabel(name: string): string {
  const hero = heroOf(name);
  if (hero) return L(heroKeys[hero]);
  const parts = name.split(' ');
  if (parts.length !== 2) return name;
  const [first, last] = parts;
  if (getLang() === 'en') {
    const a = ruFirst.indexOf(first), b = ruLast.indexOf(isFemale(first) ? last.replace(/а$/, '') : last);
    return a >= 0 && b >= 0 ? `${enFirst[a]} ${enLast[b]}` : name;
  }
  const a = enFirst.indexOf(first), b = enLast.indexOf(last);
  return a >= 0 && b >= 0 ? `${ruFirst[a]} ${ruLast[b]}${isFemale(first) ? 'а' : ''}` : name;
}

export function residentLabel(resident: Pick<Resident, 'name' | 'honorary'>): string {
  return resident.honorary ? resident.name : personLabel(resident.name);
}
