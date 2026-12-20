import { describe, expect, it } from 'vitest';
import { Simulation } from '../src/sim/simulation';
import { MINUTES_PER_DAY } from '../src/sim/clock';

describe('Первый шаг', () => {
  it('помнит первую продажу и результат после перезапуска и следующей смены', () => {
    const sim = new Simulation(42);
    sim.openCafe('kiosk');
    sim.cafe.rename('У дома');
    for (const r of sim.residents) r.aware = true;
    for (let i = 0; i < 850 && !sim.cafe.openingStory?.first; i++) sim.advance(1);
    const first = sim.cafe.openingStory!.first!;
    expect(first.day).toBe(1);
    expect(sim.cafe.today.revenue).toBe(first.price);
    expect(sim.residents[first.residentId]).toBeDefined();
    sim.advance(MINUTES_PER_DAY);
    const report = sim.reports[0];
    const restored = Simulation.restore(JSON.parse(JSON.stringify(sim.serialize())))!;
    restored.cafe.rename('Иное');
    restored.advance(MINUTES_PER_DAY);
    expect(restored.cafe.openingStory).toEqual({day: 1, first, result: {
      title: 'У дома', revenue: report.revenue, profit: report.profit,
    }});
  });
  it('выдаёт достижение без заказов, сохраняет первый заказ следующего дня', () => {
    const sim = new Simulation(42, 1430);
    sim.openCafe();
    sim.advance(10);
    expect(sim.cafe.openingStory?.result?.revenue).toBe(0);
    expect(sim.cafe.openingStory?.first).toBeUndefined();
    for (const r of sim.residents) r.aware = true;
    sim.advance(1200);
    expect(sim.cafe.openingStory?.first?.day).toBe(2);
    expect(sim.cafe.openingStory?.result?.revenue).toBe(0);
  });
  it('не выдаёт следующую покупку в старой партии за первую', () => {
    const sim = new Simulation(42);
    sim.openCafe();
    const data = JSON.parse(JSON.stringify(sim.serialize()));
    delete data.cafe.openingStory;
    const old = Simulation.restore(data)!;
    old.advance(MINUTES_PER_DAY);
    expect(old.cafe.openingStory).toBeUndefined();
  });
});
