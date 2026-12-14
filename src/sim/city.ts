// Город: несколько точек игрока в разных районах. Касса, кредит, погода и банкротство — общие,
// время идёт в ногу. Деловой квартал открывается, когда первая точка встала на ноги.
import { SAVE_VERSION, Simulation, STEP, type SaveData } from './simulation';
import { hm, MINUTES_PER_DAY } from './clock';
import { linkCommuters, syncCommuters, type CommuterIds } from './commute';
import { uniqueNames } from './residents';
import { placeCitizens } from './citizens';
import { PREMISES } from './economy';
import { FRIENDS } from './interior';
import type { Resident } from './residents';
import type { DistrictId } from './world';

export const UNLOCK = {
  /** Недельная прибыль первой точки, ₽ */
  weeklyProfit: 15_000,
  /** Столько недель подряд */
  weeks: 2,
} as const;

export interface CitySave {
  city: 1;
  main: SaveData;
  branch: SaveData | null;
  unlocked: boolean;
  /** Доля шага, не дошедшая до следующего тика (нет в старых сохранениях) */
  carry?: number;
  /** Гостевые точки в районе главной: пекарня на Садовой (нет в старых сохранениях) */
  extras?: SaveData[];
  /** Фонариков на гирлянде дружбы: друзья, открывшие заведение по ссылке игрока (нет — 0) */
  friends?: number;
  /** Пары жителей двух районов, созданные при открытии квартала */
  commuters?: CommuterIds[];
}

export interface UnlockProgress {
  /** Сколько недель подряд (с конца) прибыль была не меньше цели: 0…UNLOCK.weeks */
  weeks: number;
  /** Прибыль за последние 7 дней (или меньше, если работали меньше недели) */
  lastWeek: number;
  /** Сколько дней из текущей недели уже прошло: 0…7 */
  daysIntoWeek: number;
}

export class City {
  private carry = 0;
  /** Квартал открыт — флаг не сбрасывается, даже если прибыль потом упала */
  unlocked = false;
  /** Квартал открылся только что — интерфейс покажет карточку и сбросит флаг */
  justUnlocked = false;
  /** Сквозные жители: пары «Кленовая — квартал» */
  private commuters: [Resident, Resident][] = [];

  /** Гостевые точки в районе главной (пекарня на Садовой): жители общие, касса общая */
  readonly extras: Simulation[] = [];

  constructor(
    readonly main: Simulation,
    public branch: Simulation | null = null,
    commuters?: CommuterIds[],
  ) {
    // Один город — без тёзок: на одной карте две «Веры Ивановой» выглядят как ошибка
    uniqueNames(main.residents, new Set());
    placeCitizens(main.residents, main.district);
    if (branch) this.linkBranch(branch, commuters);
  }

  /** Пекарня на Садовой: открывается вместе с деловым кварталом, нужна своя точка на Кленовой */
  get bakery(): Simulation | null {
    return this.extras.find((p) => p.cafe.premisesId === 'bakery') ?? null;
  }

  canOpenBakery(): boolean {
    // Помещение под пекарню занял новый конкурент — открывать негде
    const taken =
      this.main.newcomer?.placeId === PREMISES.bakery.placeId ||
      (this.main.annexed && this.main.slotPlace === PREMISES.bakery.placeId) ||
      this.main.site === PREMISES.bakery.placeId;
    return this.unlocked && !this.bakery && !taken && this.main.cafe.opened && this.main.cash >= PREMISES.bakery.openingCost;
  }

  /** Гирлянда дружбы: сколько фонариков (друзей) — одна на все залы игрока */
  friends = 0;

  /** Друзья игрока открыли заведения: гирлянда во всех залах, не больше FRIENDS.max, только растёт */
  setFriends(n: number): boolean {
    const next = Math.max(this.friends, Math.min(FRIENDS.max, Math.floor(n)));
    const changed = next !== this.friends;
    this.friends = next;
    for (const p of this.points) p.cafe.interior.friends = next;
    return changed;
  }

  /** Открыть пекарню: новая точка в том же районе, жители выбирают между твоими точками */
  openBakery(): Simulation | null {
    if (!this.canOpenBakery()) return null;
    const p = new Simulation(this.main.seed * 53 + 11, this.main.time, this.main.district);
    p.attachTo(this.main);
    if (!p.openCafe('bakery')) {
      this.main.guests.splice(this.main.guests.indexOf(p), 1);
      return null;
    }
    this.extras.push(p);
    p.cafe.interior.friends = this.friends;
    this.carry = 0;
    return p;
  }

  private linkBranch(branch: Simulation, commuters?: CommuterIds[]): void {
    branch.link(this.main);
    this.commuters = linkCommuters(this.main, branch, commuters);
    // Сквозные — те же люди, что на Кленовой: имя одно на двоих. Остальным в квартале — свои имена
    const used = new Set(this.main.residents.map((r) => r.name));
    uniqueNames(
      branch.residents.filter((r) => !r.commute),
      used,
    );
    placeCitizens(branch.residents, branch.district);
  }

  get points(): Simulation[] {
    return [this.main, ...this.extras, ...(this.branch ? [this.branch] : [])];
  }

  point(district: DistrictId): Simulation | null {
    return this.points.find((p) => p.district === district) ?? null;
  }

  /** Продвинуть все точки на dt игровых минут — шаг в шаг, чтобы день у всех закрывался одновременно */
  advance(dt: number): void {
    if (!this.branch && !this.extras.length) {
      this.main.advance(dt);
      this.checkUnlock();
      return;
    }
    this.carry += dt;
    while (this.carry >= STEP && !this.main.bankrupt) {
      this.carry -= STEP;
      const day = this.main.today;
      this.main.tick();
      // Гостевые точки — сразу после главной: она только что отдала им визиты
      for (const p of this.extras) p.tick();
      if (this.branch) {
        this.branch.tick();
        // Новый день: свои люди одной точки узнают другую
        if (this.main.today !== day) syncCommuters(this.commuters, this.main, this.branch);
      }
    }
    if (!this.branch) this.checkUnlock();
  }

  /** Промотать до 6:00 утра все точки вместе */
  skipToMorning(): void {
    const left = (hm(6) - this.main.minute + MINUTES_PER_DAY) % MINUTES_PER_DAY;
    this.advance(left < 1 ? MINUTES_PER_DAY : left);
  }

  /** Прибыль по неделям, считая от последнего закрытого дня назад */
  unlockProgress(): UnlockProgress {
    const opened = this.main.reports.filter((r) => r.opened);
    const week = (i: number) => opened.slice(Math.max(0, opened.length - 7 * (i + 1)), opened.length - 7 * i);
    let weeks = 0;
    for (let i = 0; i < UNLOCK.weeks; i++) {
      const w = week(i);
      if (w.length < 7 || w.reduce((s, r) => s + r.profit, 0) < UNLOCK.weeklyProfit) break;
      weeks += 1;
    }
    const last = week(0);
    return { weeks, lastWeek: last.reduce((s, r) => s + r.profit, 0), daysIntoWeek: last.length };
  }

  /** Проверить условие и открыть квартал. true — открылся только что */
  checkUnlock(): boolean {
    if (this.unlocked) return false;
    if (this.unlockProgress().weeks < UNLOCK.weeks) return false;
    this.openDistrict();
    this.justUnlocked = true;
    return true;
  }

  /** Открыть деловой квартал: там начинается жизнь, игрок может арендовать бистро */
  openDistrict(): Simulation {
    this.unlocked = true;
    if (this.branch) return this.branch;
    // Свой seed: другие люди, но та же погода (её ведёт главная точка)
    const branch = new Simulation(this.main.seed * 31 + 7, this.main.time, 'delovoy');
    this.linkBranch(branch);
    this.branch = branch;
    branch.cafe.interior.friends = this.friends;
    this.carry = 0;
    return branch;
  }

  serialize(): CitySave {
    return {
      city: 1,
      main: this.main.serialize(),
      branch: this.branch?.serialize() ?? null,
      unlocked: this.unlocked,
      carry: this.carry,
      extras: this.extras.map((p) => p.serialize()),
      friends: this.friends,
      commuters: this.branch ? this.commuters.map(([home, work]) => [home.id, work.id]) : undefined,
    };
  }

  /** Сохранение города или старое сохранение одной точки. null — несовместимая версия */
  static restore(d: CitySave | SaveData): City | null {
    if (!('city' in d)) {
      const sim = Simulation.restore(d);
      return sim ? new City(sim) : null;
    }
    const main = Simulation.restore(d.main);
    if (!main) return null;
    const branch = d.branch && d.branch.version === SAVE_VERSION ? Simulation.restore(d.branch) : null;
    const city = new City(main, branch, d.commuters);
    city.unlocked = d.unlocked || branch !== null;
    city.carry = d.carry ?? 0;
    for (const e of d.extras ?? []) {
      const p = e.version === SAVE_VERSION ? Simulation.restore(e) : null;
      if (!p) continue;
      p.attachTo(main);
      city.extras.push(p);
    }
    // Расписания бариста гостевых точек появляются только после привязки этих точек к району.
    if (city.extras.some((p) => p.cafe.staff.some((b) => b.residentId !== undefined))) main.restoreResidentEntries(d.main.residents);
    city.setFriends(d.friends ?? 0);
    return city;
  }
}
