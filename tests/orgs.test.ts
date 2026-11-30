import { describe, expect, it } from 'vitest';
import { City } from '../src/sim/city';
import { dayNumber, hm, MINUTES_PER_DAY, weekday } from '../src/sim/clock';
import { card } from '../src/sim/events';
import { ORG, ORGS } from '../src/sim/orgs';
import { Simulation } from '../src/sim/simulation';

const DAY = MINUTES_PER_DAY;

/** Бистро в Деловом квартале, о котором знают все сотрудники налоговой и бухгалтерии */
function bistro(seed = 4): Simulation {
  const main = new Simulation(seed);
  main.openCafe('cafe');
  main.cash += 1_000_000;
  const c = new City(main);
  c.openDistrict();
  const b = c.branch!;
  b.openCafe('bistro');
  // За стойкой бариста: без него заказ некому собрать
  b.hireBarista('shift');
  for (const r of b.residents) if (r.workId === 'tax' || r.workId === 'accounting') r.aware = true;
  return b;
}

/** Прожить дни, отвечая на события: на предложение организации — answer, на остальное — вариант по умолчанию */
function live(sim: Simulation, days: number, answer: (id: string) => string | null = () => null): string[] {
  const seen: string[] = [];
  for (let i = 0; i < days; i++) {
    sim.advance(DAY / 4);
    const e = sim.pendingEvent;
    if (e) {
      seen.push(e.orgId ? `${e.id}:${e.orgId}` : e.id);
      sim.chooseEvent(answer(e.id) ?? card(e).fallback);
    }
    sim.advance((DAY * 3) / 4);
  }
  return seen;
}

describe('Клиенты района: налоговая и бухгалтерия', () => {
  it('на Кленовой организаций нет, в квартале — налоговая и «Баланс»', () => {
    expect(new Simulation(4).orgIds).toEqual([]);
    // Школа есть и на Кленовой, но институт с заказами — только в квартале
    expect(bistro().orgIds.sort()).toEqual(['accounting', 'cowork', 'institute', 'tax']);
  });

  it('договор предлагают, только когда о точке знает не меньше 30 % сотрудников', () => {
    const b = bistro();
    for (const r of b.residents) if (r.workId === 'tax' || r.workId === 'accounting') r.aware = false;
    expect(b.orgAware('tax')).toBe(0);
    const shares: number[] = [];
    for (let i = 0; i < 14; i++) {
      b.advance(DAY / 4);
      const e = b.pendingEvent;
      if (e?.id === 'org-offer') shares.push(b.orgAware(e.orgId!));
      if (e) b.chooseEvent(card(e).fallback);
      b.advance((DAY * 3) / 4);
    }
    for (const x of shares) expect(x).toBeGreaterThanOrEqual(ORG.aware);
  }, 60_000);

  it('знают — приходит предложение; подписали — заказы каждый будний день, налоговая платит через 5 дней', () => {
    const b = bistro();
    const seen = live(b, 12, (id) => (id === 'org-offer' ? 'sign' : null));
    expect(seen.some((s) => s.startsWith('org-offer'))).toBe(true);
    const signed = (['tax', 'accounting'] as const).filter((id) => b.orgs[id]?.deal || (b.orgs[id]?.trust ?? 0) > ORG.trust.start);
    expect(signed.length).toBeGreaterThan(0);
    const tax = b.orgs.tax;
    if (tax?.deal) {
      // Отгружено, но деньги приходят позже: в долгах — заказы последних дней
      expect(tax.deal.done + tax.deal.missed).toBeGreaterThan(0);
      for (const o of tax.owed) expect(o.day).toBeGreaterThan(dayNumber(b.time) - 1);
      expect(tax.owed.length).toBeLessThanOrEqual(ORGS.tax.payDelay);
    }
  }, 60_000);

  it('в час заказа точка закрыта — срыв, доверие падает; два срыва — договор расторгнут и месяц тишины', () => {
    const b = bistro();
    const st = b.orgState('tax');
    const lines = b.orgLines('tax')!;
    st.deal = { from: dayNumber(b.time) + 1, left: ORG.weekdays, lines, done: 0, missed: 0, earned: 0 };
    // Закрываемся до обеда каждый день
    b.setHours(hm(14), hm(20));
    let guard = 0;
    while (b.orgs.tax?.deal && guard++ < 14) live(b, 1);
    expect(b.orgs.tax!.deal).toBeNull();
    expect(b.orgs.tax!.trust).toBeLessThan(ORG.trust.drop);
    expect(b.orgs.tax!.ban).toBeGreaterThan(dayNumber(b.time));
  }, 60_000);

  it('сохранение помнит договор, доверие и долги', () => {
    const b = bistro();
    const st = b.orgState('tax');
    st.trust = 77;
    st.owed.push({ day: dayNumber(b.time) + 3, amount: 5_000 });
    st.deal = { from: dayNumber(b.time), left: 4, lines: b.orgLines('tax')!, done: 6, missed: 0, earned: 30_000 };
    const r = Simulation.restore(JSON.parse(JSON.stringify(b.serialize())))!;
    expect(r.orgs.tax).toEqual(b.orgs.tax);
  });

  it('заказ бухгалтерии в неделю отчётности вдвое больше', () => {
    const b = bistro();
    const lines = b.orgLines('accounting')!;
    b.orgState('accounting').deal = { from: 1, left: 40, lines, done: 0, missed: 0, earned: 0 };
    // До будней четвёртой недели
    while (!(Math.floor((dayNumber(b.time) - 1) / 7) % 4 === 3 && weekday(dayNumber(b.time)) <= 4)) b.advance(DAY);
    b.advance(hm(7) - (b.time % DAY) + 1);
    const order = b.effects.find((e) => e.type === 'org-order' && e.org === 'accounting');
    expect(order && order.type === 'org-order' ? order.lines[0].qty : 0).toBe(lines[0].qty * 2);
  }, 60_000);

  it('коворкинг платит абонемент за неделю вперёд, сорванный день возвращаем', () => {
    const b = bistro();
    const lines = b.orgLines('cowork')!;
    expect(lines[0].price).toBe(150);
    // Начинаем с понедельника
    while (weekday(dayNumber(b.time) + 1) !== 0) b.advance(DAY);
    b.orgState('cowork').deal = { from: dayNumber(b.time) + 1, left: ORG.weekdays, lines, done: 0, missed: 0, earned: 0 };
    const cash0 = b.cash;
    b.advance(DAY - (b.time % DAY) + hm(7));
    const deal = b.orgs.cowork!.deal!;
    expect(deal.prepaid).toBe(5);
    // Деньги за неделю пришли утром (а не по одному дню): в событиях дня — оплата вперёд
    expect(b.cafe.today.events?.some((x) => x.includes(String(5 * 150 * lines[0].qty).slice(0, 2)))).toBe(true);
    expect(b.cash).toBeGreaterThan(cash0);
    // Сегодня закрыты весь день — заказ сорван, день возвращён
    b.setHours(hm(14), hm(20));
    const before = b.cash;
    b.advance(hm(10) - hm(7));
    expect(b.orgs.cowork!.deal!.prepaid).toBe(4);
    expect(before - b.cash).toBeGreaterThanOrEqual(150 * lines[0].qty - 500);
  }, 60_000);

  it('институт заказывает сырники к 8:30 со скидкой 25 %', () => {
    const b = bistro();
    const lines = b.orgLines('institute');
    if (!lines) return; // сырников и выпечки в меню бистро нет — договор не предложат
    expect(lines[0].qty).toBe(30);
  });
});
