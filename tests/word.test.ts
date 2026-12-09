import { describe, expect, it } from 'vitest';
import { MINUTES_PER_DAY } from '../src/sim/clock';
import { bornResident } from '../src/sim/residents';
import { Simulation } from '../src/sim/simulation';
import { TURNOVER, WORD } from '../src/sim/word';
import { DISTRICTS } from '../src/sim/world';

type Inner = { tellGood(r: unknown): void; tellBad(r: unknown): void; rng: { chance(p: number): boolean } };

describe('Сарафан с мнением', () => {
  it('довольный гость рассказал — знакомый знает о точке и приходит с авансом доверия', () => {
    const s = new Simulation(3);
    s.openCafe('cafe');
    const friend = s.residents.find((r) => !r.aware)!;
    friend.wary = WORD.wary;
    (s as unknown as Inner).tellGood(friend);
    expect(friend.aware).toBe(true);
    expect(friend.loyalty).toBeGreaterThanOrEqual(WORD.trust);
    expect(friend.wary).toBe(0);
  });

  it('недовольный пожаловался — кто-то из его круга настораживается, привязанные — нет', () => {
    const s = new Simulation(3);
    s.openCafe('cafe');
    const inner = s as unknown as Inner;
    inner.rng.chance = () => true;
    const r = s.residents[0];
    for (const o of s.residents) if (o.id !== r.id) o.loyalty = 0.3;
    const plain = s.residents.find((o) => o.id !== r.id && o.kind === r.kind)!;
    plain.loyalty = 0;
    inner.tellBad(r);
    expect(plain.wary).toBe(WORD.wary);
    expect(s.cafe.today.wordBad).toBe(1);
    expect(s.residents.filter((o) => o.wary).length).toBe(1);
  });

  it('настороженность проходит сама', () => {
    const s = new Simulation(3);
    s.openCafe('cafe');
    const r = s.residents[5];
    r.wary = WORD.wary;
    s.advance(MINUTES_PER_DAY * 5);
    expect(r.wary).toBeCloseTo(WORD.wary - 5 * WORD.waryDecay, 5);
  });
});

describe('Смена жителей', () => {
  it('новый житель на месте уехавшего — тот же вид, каждый раз тот же человек', () => {
    const s = new Simulation(4);
    const a = bornResident(4, 'klenovaya', 10, 30)!;
    const b = bornResident(4, 'klenovaya', 10, 30)!;
    expect(a.name).toBe(b.name);
    expect(a.kind).toBe(s.residents[10].kind);
    expect(bornResident(4, 'klenovaya', 10, 31)!.name === a.name && bornResident(4, 'klenovaya', 10, 32)!.name === a.name).toBe(false);
  });

  it('за два месяца улица чуть меняется, знакомые лица остаются, сохранение помнит новых людей', () => {
    const s = new Simulation(4);
    s.openCafe('cafe');
    s.advance(MINUTES_PER_DAY * 30);
    const born = s.residents.filter((r) => r.born !== undefined);
    const expect2 = s.residents.length * TURNOVER.movePerWeek * ((30 - TURNOVER.fromDay) / 7);
    expect(born.length).toBeGreaterThan(0);
    expect(born.length).toBeLessThan(expect2 * 3 + 3);
    for (const g of s.regulars) expect(s.residents[g.residentId].born).toBeUndefined();
    const before = s.residents.map((r) => [r.name, r.workId, r.homeId, r.weekday.length].join('|'));
    const back = Simulation.restore(s.serialize())!;
    expect(back.residents.map((r) => [r.name, r.workId, r.homeId, r.weekday.length].join('|'))).toEqual(before);
    const moved = s.reports.reduce((n, r) => n + (r.movedIn ?? 0), 0);
    expect(moved).toBe(born.length);
    // Компании коллег — по нынешним местам работы, после загрузки — те же
    const groups = (s as unknown as { groups: { workId: string; members: number[]; friends?: boolean }[] }).groups;
    for (const g of groups) if (!g.friends) for (const id of g.members) expect(s.residents[id].workId).toBe(g.workId);
    expect((back as unknown as { groups: unknown }).groups).toEqual(groups);
  }, 60_000);

  it('в квартале приезжие офисные занимают БЦ «Восток» и селятся в домах района', () => {
    const s = new Simulation(5, undefined, 'delovoy');
    s.openCafe('bistro');
    for (let i = 0; i < 60; i++) {
      s.advance(MINUTES_PER_DAY);
      s.pendingEvent = null;
      s.cash = Math.max(s.cash, 100_000);
    }
    const staff = s.residents.filter((r) => r.workId === 'bc-vostok');
    expect(staff.length).toBeGreaterThan(0);
    expect(staff.length).toBeLessThanOrEqual(14);
    const homes = new Set(DISTRICTS.delovoy.places.filter((p) => p.kind === 'home').map((p) => p.id));
    for (const r of staff) {
      expect(homes.has(r.homeId)).toBe(true);
      expect(r.weekday.some((e) => e.placeId === 'bc-vostok')).toBe(true);
    }
    const back = Simulation.restore(s.serialize())!;
    expect(back.residents.map((r) => `${r.name}|${r.homeId}|${r.workId}`)).toEqual(s.residents.map((r) => `${r.name}|${r.homeId}|${r.workId}`));
  }, 120_000);
});
