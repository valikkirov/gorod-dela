// Производство пекарни: план выпечки на две закладки, склад готовой продукции, свежее и вчерашнее.
// Цепочка: сырьё (списывается само, по себестоимости) → печь → склад готового → отгрузка
// (своя витрина, свои точки, «Продукты»). Отгрузку делает Simulation: тут только учёт печи и склада.
import { hm } from './clock';
import { L } from './i18n';

export type BakeId = 'bread' | 'bun' | 'croissant';
export type RunId = 'morning' | 'day';

export const BAKES: readonly BakeId[] = ['bread', 'bun', 'croissant'];
export const RUNS: readonly RunId[] = ['morning', 'day'];

export const PRODUCTION = {
  /** Изделия: название и себестоимость сырья за штуку */
  products: {
    bread: { get name() { return L('Хлеб'); }, cost: 20 },
    bun: { get name() { return L('Булочки и пирожки'); }, cost: 25 },
    croissant: { get name() { return L('Круассаны и слойки'); }, cost: 30 },
  } as Record<BakeId, { name: string; cost: number }>,
  /** Когда готова закладка: утренняя к открытию и привозу, дневная — к обеду */
  runAt: { morning: hm(6), day: hm(13) } as Record<RunId, number>,
  runName: { get morning() { return L('Утро, к 6:00'); }, get day() { return L('День, к 13:00'); } } as Record<RunId, string>,
  /** Сколько штук печь печёт за одну закладку */
  perOven: 40,
  /** Вторая печь: цена и потолок */
  ovenCost: 60_000,
  maxOvens: 2,
  /** Вчерашнее в «Продукты»: цена за штуку (свежий хлеб магазин берёт по BAKERY.wholesalePrice) */
  oldPrice: 30,
  /** План новой пекарни */
  starterPlan: {
    morning: { bread: 20, bun: 15, croissant: 5 },
    day: { bread: 5, bun: 10, croissant: 0 },
  } as Record<RunId, Record<BakeId, number>>,
} as const;

/** Что делать со вчерашним: отвезти в «Продукты» дешевле или списать */
export type OldTo = 'shop' | 'trash';

type Counts = Record<BakeId, number>;
const zero = (): Counts => ({ bread: 0, bun: 0, croissant: 0 });

export interface ProductionSave {
  plan: Record<RunId, Counts>;
  ovens: number;
  fresh: Counts;
  old: Counts;
  oldTo: OldTo;
  /** Последняя испечённая закладка: день и какая (чтобы не испечь дважды) */
  done: { day: number; runs: RunId[] };
  /** Сколько хлеба и булок ушло на витрину сегодня: делим остаток витрины ночью */
  shelf: Counts;
}

export class Production {
  plan: Record<RunId, Counts> = {
    morning: { ...PRODUCTION.starterPlan.morning },
    day: { ...PRODUCTION.starterPlan.day },
  };
  ovens = 1;
  /** Склад готового: сегодняшнее */
  fresh: Counts = zero();
  /** Склад готового: вчерашнее (утром уходит в «Продукты» или в списание) */
  old: Counts = zero();
  oldTo: OldTo = 'shop';
  done: { day: number; runs: RunId[] } = { day: -1, runs: [] };
  shelf: Counts = zero();

  get capacity(): number {
    return PRODUCTION.perOven * this.ovens;
  }

  planned(run: RunId): number {
    return BAKES.reduce((s, b) => s + this.plan[run][b], 0);
  }

  /** Поменять план закладки: печь не резиновая — лишнее не встанет */
  setPlan(run: RunId, id: BakeId, qty: number): void {
    const others = this.planned(run) - this.plan[run][id];
    this.plan[run][id] = Math.max(0, Math.min(Math.round(qty), this.capacity - others));
  }

  /** Испечь закладку (один раз за день): сколько чего испекли и во что обошлось сырьё */
  bake(day: number, run: RunId): { items: Counts; cost: number } | null {
    if (this.done.day !== day) this.done = { day, runs: [] };
    if (this.done.runs.includes(run)) return null;
    this.done.runs.push(run);
    const items = zero();
    let cost = 0;
    for (const b of BAKES) {
      const n = this.plan[run][b];
      items[b] = n;
      this.fresh[b] += n;
      cost += n * PRODUCTION.products[b].cost;
    }
    return { items, cost };
  }

  /** Закладка уже испечена сегодня */
  baked(day: number, run: RunId): boolean {
    return this.done.day === day && this.done.runs.includes(run);
  }

  /** Взять со склада готового (свежее) */
  take(id: BakeId, want: number): number {
    const got = Math.max(0, Math.min(want, this.fresh[id]));
    this.fresh[id] -= got;
    return got;
  }

  /** Ночь: всё свежее становится вчерашним; остаток витрины вернулся на склад (хлеб и булки) */
  night(shelfLeft: number): void {
    const s = this.shelf.bread + this.shelf.bun;
    if (shelfLeft > 0 && s > 0) {
      const bread = Math.round((shelfLeft * this.shelf.bread) / s);
      this.old.bread += bread;
      this.old.bun += shelfLeft - bread;
    }
    for (const b of BAKES) {
      this.old[b] += this.fresh[b];
      this.fresh[b] = 0;
    }
    this.shelf = zero();
  }

  /** Утро: вчерашнее уходит целиком (в «Продукты» или в списание) */
  takeOld(): Counts {
    const out = this.old;
    this.old = zero();
    return out;
  }

  /** Себестоимость штук */
  static cost(items: Partial<Counts>): number {
    return BAKES.reduce((s, b) => s + (items[b] ?? 0) * PRODUCTION.products[b].cost, 0);
  }

  toJSON(): ProductionSave {
    return {
      plan: { morning: { ...this.plan.morning }, day: { ...this.plan.day } },
      ovens: this.ovens,
      fresh: { ...this.fresh },
      old: { ...this.old },
      oldTo: this.oldTo,
      done: { day: this.done.day, runs: [...this.done.runs] },
      shelf: { ...this.shelf },
    };
  }

  static load(d: ProductionSave): Production {
    const p = new Production();
    p.plan = { morning: { ...zero(), ...d.plan.morning }, day: { ...zero(), ...d.plan.day } };
    p.ovens = d.ovens;
    p.fresh = { ...zero(), ...d.fresh };
    p.old = { ...zero(), ...d.old };
    p.oldTo = d.oldTo;
    p.done = { day: d.done.day, runs: [...d.done.runs] };
    p.shelf = { ...zero(), ...d.shelf };
    return p;
  }
}
