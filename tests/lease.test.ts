import { describe, expect, it } from 'vitest';
import { City } from '../src/sim/city';
import { dayNumber, MINUTES_PER_DAY } from '../src/sim/clock';
import { card } from '../src/sim/events';
import { BUYOUT, LEASE, leaseRise, propertyTax, renewLease } from '../src/sim/lease';
import { Simulation } from '../src/sim/simulation';

const DAY = MINUTES_PER_DAY;

/** Прожить дни; на разговор об аренде ответить answer, на остальное — по умолчанию */
function live(s: Simulation, days: number, answer?: string): string[] {
  const seen: string[] = [];
  for (let i = 0; i < days; i++) {
    s.advance(DAY / 4);
    const e = s.pendingEvent;
    if (e) {
      seen.push(e.id);
      if (e.id === 'lease-renew') {
        if (answer) s.chooseEvent(answer);
      } else s.chooseEvent(card(e).fallback);
    }
    s.advance((DAY * 3) / 4);
  }
  return seen;
}

describe('Аренда как договор', () => {
  it('при открытии — договор на 4 недели по цене помещения; в отчёте дня — она же', () => {
    const s = new Simulation(3);
    s.openCafe('cafe');
    const l = s.lease!;
    expect(l.term).toBe('month');
    expect(l.rent).toBe(s.cafe.premises.rentPerDay);
    expect(l.until - l.from).toBe(LEASE.days.month);
    s.advance(DAY);
    expect(s.reports[0].rent).toBe(l.rent);
  });

  it('за неделю до конца хозяин улицы зовёт обсудить: 4 недели, 12 недель, а если поднимает — поторговаться', () => {
    const s = new Simulation(3);
    s.openCafe('cafe');
    s.cash += 1_000_000;
    let found = false;
    for (let i = 0; i < 30 && !found; i++) {
      s.advance(DAY / 4);
      const e = s.pendingEvent;
      if (e?.id === 'lease-renew') {
        found = true;
        expect(dayNumber(s.time)).toBe(s.lease!.until - LEASE.noticeDays);
        // Торг — только когда хозяин хочет поднять цену
        const ids = card(e).options.map((o) => o.id);
        expect(ids.slice(0, 2)).toEqual(['month', 'long']);
        expect(ids.includes('haggle')).toBe((e.rise ?? 0) > 0);
      } else if (e) s.chooseEvent(card(e).fallback);
      s.advance((DAY * 3) / 4);
    }
    expect(found).toBe(true);
  }, 60_000);

  it('выбрал 12 недель — с конца срока цена со скидкой и закреплена на 84 дня', () => {
    const s = new Simulation(3);
    s.openCafe('cafe');
    s.cash += 1_000_000;
    const first = { ...s.lease! };
    live(s, 30, 'long');
    const l = s.lease!;
    expect(l.term).toBe('long');
    expect(l.from).toBe(first.until);
    expect(l.until - l.from).toBe(LEASE.days.long);
    expect(l.rent).toBeLessThan(l.base);
    expect(l.rent).toBe(Math.round((l.base * (1 - LEASE.longDiscount)) / 10) * 10);
  }, 60_000);

  it('не ответил — продлевается помесячно; на 12 недель скидка не копится от срока к сроку', () => {
    const s = new Simulation(3);
    s.openCafe('cafe');
    s.cash += 1_000_000;
    live(s, 30);
    expect(s.lease!.term).toBe('month');
    expect(s.lease!.rent).toBe(s.lease!.base);
    const a = renewLease(s.lease!, 0, 'long', 100);
    const b = renewLease(a, 0, 'month', 200);
    expect(b.rent).toBe(s.lease!.base);
  }, 60_000);

  it('хозяин улицы поднимает от оживлённости (не больше 15 %), город — на 6 % по правилу', () => {
    expect(leaseRise('klenovaya', 0)).toBe(0);
    expect(leaseRise('klenovaya', 0.1)).toBeCloseTo(0.06);
    expect(leaseRise('klenovaya', 0.9)).toBe(LEASE.maxRise);
    expect(leaseRise('delovoy', 0)).toBe(LEASE.cityRise);
    expect(leaseRise('delovoy', 0.9)).toBe(LEASE.cityRise);
  });

  it('в Деловом квартале торга нет — арендует город', () => {
    const main = new Simulation(4);
    main.openCafe('cafe');
    main.cash += 1_000_000;
    const c = new City(main);
    c.openDistrict();
    const b = c.branch!;
    b.openCafe('bistro');
    b.cash += 1_000_000;
    let opts: string[] = [];
    for (let i = 0; i < 30 && !opts.length; i++) {
      b.advance(DAY / 4);
      const e = b.pendingEvent;
      if (e?.id === 'lease-renew') opts = card(e).options.map((o) => o.id);
      else if (e) b.chooseEvent(card(e).fallback);
      b.advance((DAY * 3) / 4);
    }
    expect(opts).toEqual(['month', 'long']);
  }, 120_000);

  it('сохранение помнит договор; старое сохранение без договора получает его с загрузки', () => {
    const s = new Simulation(3);
    s.openCafe('cafe');
    s.lease!.rent = 1_900;
    s.lease!.next = { term: 'long', rise: 0.1 };
    const save = JSON.parse(JSON.stringify(s.serialize()));
    const r = Simulation.restore(save)!;
    expect(r.lease).toEqual(s.lease);
    expect(r.cafe.rentPerDay).toBe(1_900);
    delete save.lease;
    const old = Simulation.restore(save)!;
    expect(old.lease!.rent).toBe(old.cafe.premises.rentPerDay);
  });

  it('выкуп: 100 дней аренды, дальше только налог; продлений больше нет; продажа — 80 % и снова аренда', () => {
    const s = new Simulation(3);
    s.openCafe('cafe');
    s.cash = 1_000_000;
    expect(s.buyPremises()).toBe(false); // первый срок аренды ещё не прошёл
    live(s, BUYOUT.afterDays + 1);
    const base = s.lease!.base;
    const price = s.buyoutPrice!;
    expect(price).toBe(Math.round((base * BUYOUT.rentDays) / 1000) * 1000);
    s.cash = price - 1;
    expect(s.buyPremises()).toBe(false); // не хватает денег
    s.cash = price + 50_000;
    const cash = s.cash;
    expect(s.buyPremises()).toBe(true);
    expect(s.cash).toBe(cash - price);
    expect(s.lease!.owned?.price).toBe(price);
    expect(s.cafe.rentPerDay).toBe(propertyTax(base));
    expect(s.buyoutPrice).toBeNull();
    // Срок договора прошёл — ни разговора о продлении, ни новой цены
    live(s, LEASE.days.month + 3);
    expect(s.lease!.owned).toBeDefined();
    expect(s.reports.at(-1)!.rent).toBe(propertyTax(base));
    const r = Simulation.restore(s.serialize())!;
    expect(r.lease!.owned?.price).toBe(price);
    expect(r.cafe.rentPerDay).toBe(propertyTax(base));
    const before = s.cash;
    expect(s.sellPremises()).toBe(true);
    expect(s.cash).toBe(before + Math.round(price * BUYOUT.resale));
    expect(s.lease!.owned).toBeUndefined();
    expect(s.cafe.rentPerDay).toBe(s.lease!.base);
  }, 120_000);
});
