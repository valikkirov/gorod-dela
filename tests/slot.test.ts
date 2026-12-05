import { describe, expect, it } from 'vitest';
import { City } from '../src/sim/city';
import { MINUTES_PER_DAY } from '../src/sim/clock';
import { card } from '../src/sim/events';
import { PREMISES } from '../src/sim/economy';
import { Simulation } from '../src/sim/simulation';
import { annexSlots } from '../src/sim/interior';
import { newcomerFor, SLOT } from '../src/sim/slot';

const DAY = MINUTES_PER_DAY;

/** Улица «прибыльная»: своих гостей достаточно для слуха */
function popular(s: Simulation): void {
  Object.defineProperty(s, 'loyalCount', { get: () => s.residents.length });
}

/** Прожить дни; на слух ответить answer, на остальное — по умолчанию */
function live(s: Simulation, days: number, answer?: string): string[] {
  const seen: string[] = [];
  for (let i = 0; i < days; i++) {
    s.advance(DAY / 4);
    const e = s.pendingEvent;
    if (e) {
      seen.push(e.id);
      if (e.id === 'rumor' && answer) s.chooseEvent(answer);
      else s.chooseEvent(card(e).fallback);
    }
    s.cash = Math.max(s.cash, 100_000);
    s.advance((DAY * 3) / 4);
  }
  return seen;
}

/** Дожить до слуха о новом заведении */
function untilRumor(s: Simulation, answer?: string): number {
  for (let i = 0; i < 60; i++) {
    if (live(s, 1, answer).includes('rumor')) return i;
  }
  throw new Error('слух так и не пришёл');
}

describe('Борьба за свободное помещение', () => {
  it('новое заведение бьёт по главному: обеды → столовая, кофе → модная кофейня, сладкое → кондитерская', () => {
    expect(newcomerFor({ lunch: 900, coffee: 500 })).toBe('canteen');
    expect(newcomerFor({ coffee: 900, snack: 300 })).toBe('trendy');
    expect(newcomerFor({ coffee: 100, snack: 300, tea: 50 })).toBe('patisserie');
  });

  it('без своих гостей слуха нет, с ними — не раньше чем через 3 недели после открытия', () => {
    const quiet = new Simulation(5);
    quiet.openCafe('cafe');
    Object.defineProperty(quiet, 'loyalCount', { get: () => 0 });
    expect(live(quiet, 30)).not.toContain('rumor');

    const s = new Simulation(5);
    s.openCafe('cafe');
    popular(s);
    const day = untilRumor(s);
    expect(day).toBeGreaterThanOrEqual(SLOT.fromDay - 1);
    expect(s.slot?.state).toBe('rumor');
  }, 60_000);

  it('Кленовая: не вмешался — через неделю открывается новый конкурент, и пекарню там уже не открыть', () => {
    const s = new Simulation(5);
    const city = new City(s);
    s.openCafe('cafe');
    popular(s);
    untilRumor(s, 'let');
    live(s, SLOT.rumorDays);
    expect(s.newcomer).not.toBeNull();
    expect(s.newcomer!.placeId).toBe(SLOT.place.klenovaya);
    expect(s.slot?.state).toBe('taken');
    expect(s.rivals).toContain(s.newcomer);
    city.unlocked = true;
    s.cash += PREMISES.bakery.openingCost;
    expect(city.canOpenBakery()).toBe(false);
  }, 60_000);

  it('Кленовая: снял помещение — платишь половину его аренды, конкурент не открывается; отпустил — платить перестаёшь', () => {
    const s = new Simulation(5);
    s.openCafe('cafe');
    popular(s);
    untilRumor(s, 'take');
    const hold = Math.round((SLOT.rent.klenovaya * SLOT.holdShare) / 10) * 10;
    expect(s.slot?.state).toBe('held');
    expect(s.cafe.holdRent).toBe(hold);
    expect(s.cafe.rentPerDay).toBe(s.lease!.rent + hold);
    live(s, SLOT.rumorDays + 2);
    expect(s.newcomer).toBeNull();
    expect(s.reports.at(-1)!.rent).toBe(s.cafe.rentPerDay);
    s.releaseSlot();
    expect(s.cafe.holdRent).toBe(0);
    expect(s.slot?.state).toBe('free');
    expect(s.slot?.cooldown).toBeGreaterThan(s.today);
  }, 60_000);

  it('Деловой квартал: город разыгрывает помещение на торгах — выиграл по ставке или там открываются они', () => {
    for (const win of [true, false]) {
      const s = new Simulation(7, undefined, 'delovoy');
      s.openCafe('bistro');
      popular(s);
      untilRumor(s, 'bid-high');
      expect(s.slot?.bid).toBe('high');
      (s as unknown as { eventRng: { chance: () => boolean } }).eventRng.chance = () => win;
      live(s, SLOT.rumorDays);
      if (win) {
        expect(s.slot?.state).toBe('held');
        expect(s.cafe.holdRent).toBe(Math.round((SLOT.rent.delovoy * SLOT.bid.high.share) / 10) * 10);
        expect(s.newcomer).toBeNull();
      } else {
        expect(s.slot?.state).toBe('taken');
        expect(s.newcomer?.placeId).toBe('gym');
        expect(s.cafe.holdRent).toBe(0);
      }
    }
  }, 120_000);

  it('сохранение помнит помещение, плату за него и нового конкурента', () => {
    const s = new Simulation(5);
    s.openCafe('cafe');
    popular(s);
    untilRumor(s, 'let');
    live(s, SLOT.rumorDays);
    const r = Simulation.restore(s.serialize())!;
    expect(r.slot).toEqual(s.slot);
    expect(r.newcomer?.t.name).toBe(s.newcomer?.t.name);
    expect(r.newcomer?.placeId).toBe(s.newcomer?.placeId);

    const h = new Simulation(5);
    h.openCafe('cafe');
    popular(h);
    untilRumor(h, 'take');
    const hr = Simulation.restore(h.serialize())!;
    expect(hr.cafe.holdRent).toBe(h.cafe.holdRent);
  }, 120_000);

  it('второй зал: держишь помещение — присоединяешь за ремонт, там 6 мест под мебель; отпустил — мебель продана', () => {
    const s = new Simulation(5);
    s.openCafe('cafe');
    popular(s);
    s.cash += 200_000;
    expect(s.placeFurniture('x-sofa', 'sofa')).toBe(false);
    untilRumor(s, 'take');
    const seats = s.cafe.interior.seats;
    const cash = s.cash;
    expect(s.annexSlot()).toBe(true);
    expect(s.cash).toBe(cash - SLOT.annexCost.klenovaya);
    expect(s.annexed).toBe(true);
    expect(s.cafe.holdRent).toBe(SLOT.rent.klenovaya * SLOT.holdShare);
    expect(annexSlots('cafe')).toHaveLength(6);
    expect(s.placeFurniture('x-sofa', 'sofa')).toBe(true);
    expect(s.placeFurniture('x-table-4', 'table4')).toBe(true);
    expect(s.cafe.interior.seats).toBe(seats + 6);
    // Готовая комплектация основного зала второй зал не трогает
    s.applyPreset('premium');
    expect(s.cafe.interior.layout['x-sofa']).toBe('sofa');
    // Пока второй зал открыт, слух не приходит, а пекарню в этом помещении не открыть
    const city = new City(s);
    city.unlocked = true;
    expect(city.canOpenBakery()).toBe(false);
    const r = Simulation.restore(s.serialize())!;
    expect(r.annexed).toBe(true);
    expect(r.cafe.interior.layout['x-table-4']).toBe('table4');
    s.releaseSlot();
    expect(s.annexed).toBe(false);
    expect(s.cafe.interior.layout['x-sofa']).toBeUndefined();
    expect(s.cafe.holdRent).toBe(0);
  }, 60_000);
});
