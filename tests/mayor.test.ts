import { describe, expect, it } from 'vitest';
import { MINUTES_PER_DAY } from '../src/sim/clock';
import { card } from '../src/sim/events';
import { civicBoost, MAYOR, PROJECTS, tally, winner, type ProjectId } from '../src/sim/mayor';
import { Simulation } from '../src/sim/simulation';

const DAY = MINUTES_PER_DAY;

function live(s: Simulation, days: number): void {
  for (let i = 0; i < days; i++) {
    s.advance(DAY / 2);
    if (s.pendingEvent) s.chooseEvent(card(s.pendingEvent).fallback);
    s.cash = Math.max(s.cash, 100_000);
    s.advance(DAY / 2);
  }
}

describe('Мэрия', () => {
  it('голосование → стройка → улучшение, аренда со следующего срока дороже', () => {
    const s = new Simulation(6);
    s.openCafe('cafe');
    live(s, MAYOR.firstDay - s.today);
    const v = s.civic.vote!;
    expect(v).toBeTruthy();
    expect(v.projects.length).toBe(MAYOR.ballot);
    for (const p of v.projects) expect(PROJECTS[p].districts).toContain('klenovaya');
    // Жители голосуют постепенно
    const first = s.civicTally!;
    expect(first.cast).toBeGreaterThan(0);
    expect(first.cast).toBeLessThan(first.voters);
    expect(s.voteCivic(v.projects[2])).toBe(true);
    const base = s.lease!.base;
    live(s, MAYOR.voteDays);
    const build = s.civic.build!;
    expect(build).toBeTruthy();
    expect(s.civic.vote).toBeNull();
    live(s, MAYOR.buildDays);
    expect(s.civic.done.map((d) => d.id)).toEqual([build.id]);
    expect(s.improved.has(build.id)).toBe(true);
    expect(s.lease!.base).toBe(Math.round((base * (1 + MAYOR.rentRise)) / 10) * 10);
    // Сохранение помнит мэрию
    const back = Simulation.restore(s.serialize())!;
    expect(back.civic).toEqual(s.civic);
    expect(back.civic.next).toBe(MAYOR.firstDay + MAYOR.every);
  }, 120_000);

  it('голос игрока весит 15 % голосующих: решает близкую гонку, единодушие не перебивает', () => {
    const s = new Simulation(6);
    const vote = { projects: ['flowers', 'lights', 'fair'] as ProjectId[], from: 20, until: 23 };
    const plain = tally(6, s.residents, vote, 23, true);
    const total = Object.values(plain.votes).reduce((a, b) => a + b, 0);
    expect(total).toBe(plain.voters);
    const mine = tally(6, s.residents, { ...vote, player: 'fair' }, 23, true);
    expect(mine.votes.fair - plain.votes.fair).toBe(Math.round(plain.voters * MAYOR.playerShare));
    // Отстающий проект побеждает с голосом игрока, только если отрыв меньше его веса
    const top = winner(plain, vote.projects);
    for (const p of vote.projects) {
      if (p === top) continue;
      const w = winner(tally(6, s.residents, { ...vote, player: p }, 23, true), vote.projects);
      expect(w === p).toBe(plain.votes[top] - plain.votes[p] < mine.player || (plain.votes[top] - plain.votes[p] === mine.player && vote.projects.indexOf(p) < vote.projects.indexOf(top)));
    }
  });

  it('улучшения меняют желания: обед у офисных в будни, вечер, выходные', () => {
    const s = new Simulation(6);
    const office = s.residents.find((r) => r.kind === 'office')!;
    expect(civicBoost(new Set(), office, 13 * 60, false)).toBeUndefined();
    expect(civicBoost(new Set(['green']), office, 13 * 60, false)!.lunch).toBeCloseTo(MAYOR.greenLunch);
    expect(civicBoost(new Set(['green']), office, 13 * 60, true)).toBeUndefined();
    expect(civicBoost(new Set(['lights']), office, 18 * 60, false)!.coffee).toBeCloseTo(MAYOR.eveningBoost);
    expect(civicBoost(new Set(['fair']), office, 12 * 60, true)!.bar).toBeCloseTo(MAYOR.fairBoost);
    expect(civicBoost(new Set(['trees']), office, 12 * 60, false, 'rain')!.coffee).toBeCloseTo(MAYOR.treesBoost);
    expect(civicBoost(new Set(['trees']), office, 12 * 60, false, 'sunny')).toBeUndefined();
    const student = s.residents.find((r) => r.kind === 'student')!;
    expect(civicBoost(new Set(['bikes']), student, 12 * 60, false)!.snack).toBeCloseTo(MAYOR.bikesBoost);
    expect(civicBoost(new Set(['bikes']), office, 12 * 60, false)).toBeUndefined();
  });
});
