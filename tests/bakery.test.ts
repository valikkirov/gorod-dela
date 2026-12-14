import { describe, expect, it } from 'vitest';
import { MARKDOWN_DEFAULT } from '../src/sim/cafe';
import { City } from '../src/sim/city';
import { hm, MINUTES_PER_DAY } from '../src/sim/clock';
import { PREMISES } from '../src/sim/economy';
import { PRODUCTION } from '../src/sim/production';
import { Simulation } from '../src/sim/simulation';

const DAY = MINUTES_PER_DAY;

/** Город с кафе на Кленовой и открытым кварталом: пекарню уже можно открыть */
function cityWithCafe(seed = 4): City {
  const main = new Simulation(seed);
  main.openCafe('cafe');
  main.buySign();
  const c = new City(main);
  c.advance(3 * DAY);
  c.openDistrict();
  return c;
}

describe('Пекарня на Садовой', () => {
  it('открывается второй точкой в районе: жители и касса общие, своего конкурента нет', () => {
    const c = cityWithCafe();
    const cash = c.main.cash;
    expect(c.canOpenBakery()).toBe(true);
    const b = c.openBakery()!;
    expect(b).not.toBeNull();
    expect(b.residents).toBe(c.main.residents);
    expect(b.rival).toBeNull();
    expect(c.main.cash).toBe(cash - PREMISES.bakery.openingCost);
    expect(b.cafe.menu.every((m) => m.kind !== 'lunch')).toBe(true);
    expect(b.cafe.hasItem('bread')).toBe(true);
    expect(c.canOpenBakery()).toBe(false);
  }, 60_000);

  it('за неделю жители ходят в обе точки, кафе своё не теряет полностью', () => {
    const c = cityWithCafe();
    const b = c.openBakery()!;
    // Владелец стоит в кафе — в пекарне нужен свой человек
    expect(b.hireBarista('shift')).toBe(true);
    c.advance(7 * DAY);
    const week = (s: Simulation) => s.reports.slice(-7).reduce((x, r) => x + r.guests, 0);
    expect(week(b)).toBeGreaterThan(30);
    expect(week(c.main)).toBeGreaterThan(30);
    // Своя выпечка продаётся только в пекарне
    expect(c.main.cafe.fits('bread')).toBe(false);
  }, 120_000);

  it('вечером своя выпечка дешевле, утром — по полной', () => {
    const c = cityWithCafe();
    const b = c.openBakery()!;
    const bread = b.cafe.menu.find((m) => m.id === 'bread')!;
    expect(b.cafe.priceAt(bread, hm(9))).toBe(bread.price);
    expect(b.cafe.priceAt(bread, MARKDOWN_DEFAULT.from + 30)).toBeLessThan(bread.price);
    const coffee = b.cafe.menu.find((m) => m.kind === 'coffee')!;
    expect(b.cafe.priceAt(coffee, MARKDOWN_DEFAULT.from + 30)).toBe(coffee.price);
    b.setMarkdown(null);
    expect(b.cafe.priceAt(bread, MARKDOWN_DEFAULT.from + 30)).toBe(bread.price);
  }, 60_000);

  it('непроданное к ночи становится вчерашним, а утром — в «Продукты» дешевле или в списание', () => {
    const c = cityWithCafe();
    const b = c.openBakery()!;
    b.hireBarista('shift');
    // Печём с запасом — что-то точно останется
    b.setPlan('morning', 'bun', 40);
    b.setPlan('day', 'bun', 40);
    c.advance(2 * DAY);
    const r = b.reports.at(-1)!;
    expect(r.old?.qty ?? 0).toBeGreaterThan(0);
    expect(r.old?.to).toBe('shop');
    b.setOldTo('trash');
    c.advance(DAY);
    const t = b.reports.at(-1)!;
    expect(t.old?.to).toBe('trash');
    expect(t.writtenOffItems.oven ?? 0).toBeGreaterThan(0);
  }, 120_000);

  it('пекарня переживает сохранение и продолжает работать', () => {
    const c = cityWithCafe();
    c.openBakery()!.hireBarista('shift');
    c.advance(2 * DAY);
    const back = City.restore(JSON.parse(JSON.stringify(c.serialize())))!;
    expect(back.bakery).not.toBeNull();
    expect(back.bakery!.residents).toBe(back.main.residents);
    c.advance(DAY);
    back.advance(DAY);
    expect(back.bakery!.reports.length).toBe(c.bakery!.reports.length);
    expect(back.bakery!.reports.at(-1)!.guests).toBeGreaterThan(0);
  }, 120_000);

  it('сохранение посреди смены восстанавливает текущее занятие бариста пекарни', () => {
    const c = new City(new Simulation(5));
    c.main.openCafe('cafe');
    c.openDistrict();
    const b = c.openBakery()!;
    const { residentId } = b.staffCandidates()[0];
    expect(b.hireCandidate('shift', residentId)).toBe(true);
    const r = c.main.residents[residentId];
    const shift = r.schedule.find((entry) => entry.placeId === b.shopId)!;
    c.advance(shift.start - c.main.minute + 4);
    expect(r.entry).toBe(shift);

    const back = City.restore(JSON.parse(JSON.stringify(c.serialize())))!;
    const restored = back.main.residents[residentId];
    expect(restored.entry).toEqual(shift);
    expect(restored.schedule).toContain(restored.entry);
    back.advance(1);
    expect(restored.entry.placeId).toBe(b.shopId);
  });
});

describe('Производство пекарни', () => {
  it('без своего человека печь стоит', () => {
    const c = cityWithCafe();
    const b = c.openBakery()!;
    c.advance(DAY);
    const r = b.reports.at(-1)!;
    expect(r.noBaker).toBe(true);
    expect(r.baked ?? 0).toBe(0);
  }, 60_000);

  it('две закладки: утром хлеб и булки на витрину, хлеб в «Продукты», днём круассаны добирают запас точек', () => {
    const c = cityWithCafe();
    const b = c.openBakery()!;
    b.hireBarista('shift');
    b.setWholesale(10);
    b.setPlan('morning', 'croissant', 10);
    b.setPlan('day', 'croissant', 20);
    c.main.setKeep('bakery', 20);
    c.main.setKeep('bakery', 20, true);
    c.advance(3 * DAY);
    const r = b.reports.at(-1)!;
    const p = b.production!;
    expect(r.baked).toBe(p.planned('morning') + p.planned('day'));
    expect(r.wholesale?.qty).toBe(10);
    // Утром точке не хватило 10 круассанов (докупила у поставщика), днём добрали
    expect(r.ovenShort ?? 0).toBeGreaterThan(0);
    expect(r.suppliedDay ?? 0).toBeGreaterThan(0);
  }, 120_000);

  it('план не больше печи; вторая печь вдвое больше', () => {
    const c = cityWithCafe();
    const b = c.openBakery()!;
    const p = b.production!;
    b.setPlan('morning', 'bread', 500);
    expect(p.planned('morning')).toBe(PRODUCTION.perOven);
    b.cash += PRODUCTION.ovenCost;
    expect(b.buyOven()).toBe(true);
    expect(p.capacity).toBe(PRODUCTION.perOven * 2);
    b.setPlan('morning', 'bun', 500);
    expect(p.planned('morning')).toBe(PRODUCTION.perOven * 2);
    expect(b.buyOven()).toBe(false);
  }, 60_000);

  it('производство переживает сохранение: план, печи, склад готового', () => {
    const c = cityWithCafe();
    const b = c.openBakery()!;
    b.hireBarista('shift');
    b.setPlan('day', 'croissant', 15);
    b.setOldTo('trash');
    c.advance(DAY + DAY / 2);
    const back = City.restore(JSON.parse(JSON.stringify(c.serialize())))!;
    expect(back.bakery!.production!.toJSON()).toEqual(b.production!.toJSON());
  }, 120_000);
});
