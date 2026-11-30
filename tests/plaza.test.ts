import { describe, expect, it } from 'vitest';
import { hm } from '../src/sim/clock';
import { Simulation } from '../src/sim/simulation';
import { DISTRICTS, entrancesOf, place } from '../src/sim/world';

describe('Площадь Гордеева в Деловом квартале', () => {
  it('на карте налоговая, бухгалтерия, три старых дома и площадь вместо скверов', () => {
    const ids = DISTRICTS.delovoy.places.map((p) => p.id);
    for (const id of ['tax', 'accounting', 'house-1', 'house-2', 'house-3', 'bigpark', 'park']) expect(ids).toContain(id);
    expect(place('bigpark', 'delovoy').name).toBe('Площадь Гордеева');
    expect(place('tax', 'delovoy').kind).toBe('office');
    // Двери налоговой и бухгалтерии — на площадь: в них можно войти с проспекта и с Садовой
    for (const id of ['tax', 'accounting']) expect(entrancesOf(place(id, 'delovoy')).length).toBe(2);
    // Кленовая не изменилась: там прежний сквер
    expect(place('bigpark').name).not.toBe('Площадь Гордеева');
    expect(DISTRICTS.klenovaya.places.some((p) => p.id === 'tax')).toBe(false);
  });

  it('нажатие по зданию над площадью выбирает здание, а не площадь', () => {
    const places = DISTRICTS.delovoy.places;
    const tax = place('tax', 'delovoy');
    const x = tax.rect.x + tax.rect.w / 2;
    const y = tax.rect.y + tax.rect.h / 2;
    const hit = places.find((p) => x >= p.rect.x && x <= p.rect.x + p.rect.w && y >= p.rect.y && y <= p.rect.y + p.rect.h);
    expect(hit?.id).toBe('tax');
  });

  it('в налоговой и бухгалтерии работают люди, в старых домах живут — и утром они доходят до работы', () => {
    const sim = new Simulation(5 * 31 + 7, hm(6, 0), 'delovoy');
    const tax = sim.residents.filter((r) => r.workId === 'tax');
    const acc = sim.residents.filter((r) => r.workId === 'accounting');
    const old = sim.residents.filter((r) => r.homeId.startsWith('house-'));
    expect(tax.length).toBeGreaterThanOrEqual(14);
    expect(acc.length).toBeGreaterThanOrEqual(9);
    expect(old.length).toBeGreaterThanOrEqual(10);
    sim.advance(hm(11, 0) - hm(6, 0));
    const atTax = sim.residents.filter((r) => r.placeId === 'tax' && !r.walking).length;
    const atAcc = sim.residents.filter((r) => r.placeId === 'accounting' && !r.walking).length;
    expect(atTax).toBeGreaterThan(5);
    expect(atAcc).toBeGreaterThan(3);
  }, 60_000);
});
