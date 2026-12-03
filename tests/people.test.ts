import { describe, expect, it } from 'vitest';
import { dayNumber, hm, MINUTES_PER_DAY, weekday } from '../src/sim/clock';
import { card } from '../src/sim/events';
import { Simulation } from '../src/sim/simulation';
import { STAFF } from '../src/sim/staff';

const DAY = MINUTES_PER_DAY;

function cafe(seed = 7): Simulation {
  const s = new Simulation(seed);
  s.openCafe('cafe');
  s.cash += 1_000_000;
  return s;
}

describe('Персонал из жителей района', () => {
  it('кандидаты — жители района с свободным временем, одни и те же до найма', () => {
    const s = cafe();
    const a = s.staffCandidates();
    expect(a.length).toBe(STAFF.candidates);
    for (const c of a) {
      const r = s.residents[c.residentId];
      expect(STAFF.kinds).toContain(r.kind);
      expect(r.homeId).not.toBe('metro');
      expect(c.name).toBe(r.name);
      expect(c.skill).toBeGreaterThanOrEqual(STAFF.skill.min);
      expect(c.skill).toBeLessThanOrEqual(STAFF.skill.max);
      expect(c.rate).toBeGreaterThanOrEqual(STAFF.rate.min);
      expect(c.rate).toBeLessThanOrEqual(STAFF.rate.max);
    }
    expect(s.staffCandidates()).toEqual(a);
    // Нанятый пропадает из списка
    expect(s.hireCandidate('hourly', a[0].residentId)).toBe(true);
    expect(s.staffCandidates().some((c) => c.residentId === a[0].residentId)).toBe(false);
  });

  it('студент в будни выходит только после пар, пенсионер — до 16:00', () => {
    const s = cafe();
    const b = s.cafe.hire('hourly', { residentId: 1, name: 'Тест', skill: 1, rate: 300, avail: { weekdayFrom: STAFF.studentFrom } })!;
    s.cafe.weekday = 1;
    expect(s.cafe.availableNow(b, hm(10))).toBe(false);
    expect(s.cafe.availableNow(b, hm(15))).toBe(true);
    s.cafe.weekday = 6;
    expect(s.cafe.availableNow(b, hm(10))).toBe(true);
    const p = s.cafe.hire('hourly', { residentId: 2, name: 'Тест2', skill: 1, rate: 300, avail: { to: STAFF.pensionerTo } })!;
    expect(s.cafe.availableNow(p, hm(17))).toBe(false);
  });

  it('нанятый житель приходит на работу по карте и получает свою ставку', () => {
    const s = cafe();
    const c = s.staffCandidates().find((x) => x.kind !== 'student') ?? s.staffCandidates()[0];
    s.hireCandidate('shift', c.residentId);
    const r = s.residents[c.residentId];
    // В рабочий день к середине смены он у точки
    let seen = false;
    for (let i = 0; i < 3 && !seen; i++) {
      s.advance(DAY - (s.time % DAY) + hm(13));
      const b = s.cafe.staff[0];
      if (s.staffWindow(b, weekday(dayNumber(s.time)))) seen = r.placeId === s.shopId && !r.walking;
    }
    expect(seen).toBe(true);
    // Смена дороже или дешевле — по его ставке
    const b = s.cafe.staff[0];
    expect(s.cafe.staffRate(b)).toBe(c.rate);
  }, 60_000);

  it('шесть дней подряд без выходного — устал и медленнее; выходной снимает', () => {
    const s = cafe();
    const c = s.staffCandidates()[0];
    s.hireCandidate('shift', c.residentId);
    const b = s.cafe.staff[0];
    b.avail = undefined;
    const fresh = s.cafe.staffSpeed(b);
    b.streak = STAFF.tiredStreak;
    expect(s.cafe.isTired(b)).toBe(true);
    expect(s.cafe.staffSpeed(b)).toBeCloseTo(fresh * STAFF.tiredSpeed);
    b.workedToday = false;
    s.cafe.endStaffDay();
    expect(b.streak).toBe(0);
  });

  it('опыт растёт за отработанные дни, но не больше +30 %', () => {
    const s = cafe();
    const c = s.staffCandidates()[0];
    s.hireCandidate('shift', c.residentId);
    const b = s.cafe.staff[0];
    b.xp = 1000;
    expect(s.cafe.staffSpeed(b)).toBeCloseTo((b.skill ?? 1) + STAFF.xpMax);
  });

  it('недовольного переманивает конкурент: прибавка удерживает, отказ — уходит', () => {
    for (const choice of ['raise', 'let'] as const) {
      const s = cafe(11);
      const c = s.staffCandidates()[0];
      s.hireCandidate('hourly', c.residentId);
      const b = s.cafe.staff[0];
      let got = false;
      for (let i = 0; i < 40 && !got; i++) {
        b.mood = 10;
        s.advance(DAY / 4);
        const e = s.pendingEvent;
        if (e?.id === 'staff-poach') {
          got = true;
          expect(card(e).options.map((o) => o.id)).toEqual(['raise', 'let']);
          s.chooseEvent(choice);
        } else if (e) s.chooseEvent(card(e).fallback);
        s.advance((DAY * 3) / 4);
      }
      expect(got).toBe(true);
      if (choice === 'raise') {
        expect(s.cafe.staff[0].rate).toBeGreaterThan(c.rate);
      } else expect(s.cafe.staff.length).toBe(0);
    }
  }, 120_000);

  it('сохранение помнит человека за стойкой и его путь на работу', () => {
    const s = cafe();
    const c = s.staffCandidates()[0];
    s.hireCandidate('hourly', c.residentId);
    s.advance(hm(4));
    const b = s.cafe.staff[0];
    b.xp = 5;
    b.mood = 61;
    const r = Simulation.restore(JSON.parse(JSON.stringify(s.serialize())))!;
    expect(r.cafe.staff[0]).toEqual(b);
    const was = s.residents[c.residentId];
    const now = r.residents[c.residentId];
    expect(now.entry.placeId).toBe(was.entry.placeId);
    expect(now.entry.start).toBe(was.entry.start);
  });
});
