import { describe, expect, it } from 'vitest';
import { hm, MINUTES_PER_DAY } from '../src/sim/clock';
import { PREMISES } from '../src/sim/economy';
import type { Visit } from '../src/sim/residents';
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

  it('при переезде гости уходят по своим делам, а бариста в тот же день работает по новому адресу', () => {
    const s = new Simulation(7, hm(10));
    expect(s.openCafe('cafe')).toBe(true);
    s.cash = 100_000;
    const oldAddress = s.shopId;
    const staff = s.staffCandidates()[0];
    expect(s.hireCandidate('shift', staff.residentId)).toBe(true);
    const barista = s.residents[staff.residentId];
    expect(barista.schedule.some((entry) => entry.placeId === oldAddress)).toBe(true);

    const stages: Visit['stage'][] = ['going', 'queued', 'dining'];
    const guests = s.residents.filter((r) => r.id !== barista.id).slice(0, stages.length);
    for (const [i, stage] of stages.entries()) {
      const r = guests[i];
      r.placeId = oldAddress;
      r.walking = stage === 'going';
      r.visit = { want: { kind: 'coffee', mode: 'replace', dwell: 30 }, itemId: 'latte', stage, since: s.time, until: s.time + 30 };
      if (stage === 'queued') s.cafe.join(r.id, r.visit.itemId);
    }

    expect(s.moveShop()).toBe(true);
    expect(s.cafe.busy).toBe(0);
    for (const r of guests) {
      expect(r.visit).toBeNull();
      expect(r.placeId).toBe(r.entry.placeId);
      expect(r.placeId).not.toBe(oldAddress);
    }
    expect(barista.schedule.some((entry) => entry.placeId === s.shopId)).toBe(true);
    expect(barista.schedule.some((entry) => entry.placeId === oldAddress)).toBe(false);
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
