import { describe, expect, it } from 'vitest';
import { MINUTES_PER_DAY } from '../src/sim/clock';
import { PREMISES } from '../src/sim/economy';
import { Simulation } from '../src/sim/simulation';
import { SLOT } from '../src/sim/slot';

describe('Переезд в свободное помещение', () => {
  function opened(): Simulation {
    const s = new Simulation(7);
    s.openCafe('cafe');
    s.advance(MINUTES_PER_DAY * 3);
    s.cash = 100_000;
    return s;
  }

  it('кафе переезжает: новый адрес, аренда помещения, половина привязанности у знавших старый адрес', () => {
    const s = opened();
    const place = s.slotPlace!;
    expect(place).toBeTruthy();
    const cost = s.moveCost;
    expect(cost).toBe(SLOT.moveCost.klenovaya);
    const r = s.residents.find((x) => x.aware)!;
    r.loyalty = 0.6;
    const cash = s.cash;
    expect(s.moveShop()).toBe(true);
    expect(s.shopId).toBe(place);
    expect(s.cash).toBe(cash - cost!);
    expect(s.lease?.rent).toBe(SLOT.rent.klenovaya);
    expect(r.loyalty).toBeCloseTo(0.3);
    expect(s.slot?.state).toBe('moved');
    // Второй раз — нельзя
    expect(s.moveCost).toBeNull();
    expect(s.moveShop()).toBe(false);
  });

  it('нельзя переехать, если денег мало или помещение занял новичок', () => {
    const s = opened();
    s.cash = 100;
    expect(s.moveShop()).toBe(false);
    const t = opened();
    t.newcomer = { placeId: t.slotPlace!, kind: 'trendy', openedDay: t.today } as never;
    expect(t.moveCost).toBeNull();
  });

  it('новый адрес переживает сохранение, слухов о помещении больше нет', () => {
    const s = opened();
    s.moveShop();
    const back = Simulation.restore(s.serialize())!;
    expect(back.shopId).toBe(s.shopId);
    expect(back.shopId).not.toBe(PREMISES[s.cafe.premisesId].placeId);
    Object.defineProperty(back, 'loyalCount', { get: () => back.residents.length });
    back.advance(MINUTES_PER_DAY * 40);
    expect(back.slot?.state).toBe('moved');
    expect(back.newcomer).toBeFalsy();
  }, 30_000);
});
