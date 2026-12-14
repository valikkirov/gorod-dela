import { describe, expect, it } from 'vitest';
import { City } from '../src/sim/city';
import { CALENDAR, isStudyBreak, monthOf, seasonOf, VERANDA } from '../src/sim/calendar';
import { hm, MINUTES_PER_DAY } from '../src/sim/clock';
import { card } from '../src/sim/events';
import { currentEntry } from '../src/sim/residents';
import { Simulation } from '../src/sim/simulation';

const DAY = MINUTES_PER_DAY;

/** Перемотать на начало дня d (события — по умолчанию) */
function toDay(s: Simulation, d: number): void {
  while (s.today < d) {
    s.advance(DAY / 2);
    if (s.pendingEvent) s.chooseEvent(card(s.pendingEvent).fallback);
  }
}

describe('Календарь сезонов: игровой год', () => {
  it('месяц — неделя, игра начинается в апреле; лето с 15-го дня, зима с 57-го; год — 84 дня', () => {
    expect(CALENDAR.monthDays).toBe(7);
    expect(monthOf(1)).toBe(3);
    expect(seasonOf(1)).toBe('spring');
    expect(seasonOf(14)).toBe('spring');
    expect(seasonOf(15)).toBe('summer');
    expect(seasonOf(36)).toBe('autumn');
    expect(seasonOf(57)).toBe('winter');
    expect(seasonOf(78)).toBe('spring');
    expect(monthOf(85)).toBe(monthOf(1));
    expect(isStudyBreak(22)).toBe(true);
    expect(isStudyBreak(36)).toBe(false);
  });

  it('погода по сезону: зимой снег и мороз, летом жара', () => {
    const s = new Simulation(4);
    s.openCafe('cafe');
    const kinds = new Map<string, Set<string>>();
    for (let d = 1; d <= 70; d++) {
      toDay(s, d);
      const set = kinds.get(s.season) ?? new Set();
      set.add(s.weather.kind);
      kinds.set(s.season, set);
    }
    expect([...kinds.get('winter')!].every((k) => ['snow', 'frost', 'cloudy', 'sunny'].includes(k))).toBe(true);
    expect(kinds.get('summer')!.has('hot')).toBe(true);
    expect(kinds.get('autumn')!.has('hot')).toBe(false);
  }, 300_000);

  it('летнее меню — только летом; в сезон оно нравится больше', () => {
    const s = new Simulation(4);
    s.openCafe('cafe');
    s.cash = 1e6;
    expect(s.addMenuItem('icecream')).toBe(false);
    toDay(s, 15);
    expect(s.season).toBe('summer');
    expect(s.inSeason('icecream')).toBe(true);
    expect(s.addMenuItem('icecream')).toBe(true);
    expect(s.inSeason('cocoa')).toBe(s.holiday);
  }, 120_000);

  it('веранда: летом без дождя +6 мест, в остальное время сложена; переживает сохранение', () => {
    const s = new Simulation(4);
    s.openCafe('cafe');
    s.cash = 1e6;
    const seats = s.cafe.interior.seats;
    expect(s.buyVeranda()).toBe(true);
    expect(s.buyVeranda()).toBe(false);
    expect(s.verandaOpen).toBe(false); // апрель
    expect(s.seatCap).toBe(seats);
    toDay(s, 15);
    s.weather = { ...s.weather, kind: 'sunny' };
    expect(s.verandaOpen).toBe(true);
    expect(s.seatCap).toBe(s.cafe.interior.seats + VERANDA.seats);
    s.weather = { ...s.weather, kind: 'rain' };
    expect(s.verandaOpen).toBe(false);
    expect(Simulation.restore(s.serialize())!.veranda).toBe(true);
  }, 120_000);

  it('каникулы: институт не заказывает, студенты не идут на учёбу', () => {
    const main = new Simulation(4);
    main.openCafe('cafe');
    const c = new City(main);
    c.openDistrict();
    const b = c.branch!;
    b.openCafe('bistro');
    const step = (to: number) => {
      while (b.today < to) {
        c.advance(DAY / 2);
        for (const s of [main, b]) if (s.pendingEvent) s.chooseEvent(card(s.pendingEvent).fallback);
      }
    };
    step(22);
    Object.assign(b.orgs, { institute: { trust: 80, deal: { lines: [{ itemId: 'croissant', name: 'x', qty: 10 }], left: 40, done: 0, missed: 0, earned: 0, from: 1 }, owed: [], ban: 0, renewals: 0 } });
    while (b.today < 23) {
      c.advance(DAY / 2);
      for (const s of [main, b]) if (s.pendingEvent) s.chooseEvent(card(s.pendingEvent).fallback);
    }
    expect(isStudyBreak(b.today)).toBe(true);
    const left = b.orgs.institute!.deal!.left;
    c.advance(DAY);
    expect(b.orgs.institute!.deal!.left).toBe(left);
    expect(b.residents.filter((r) => r.activity === 'study').length).toBe(0);
  }, 300_000);

  it('замена учёбы прогулкой срабатывает один раз и восстанавливается из сохранения', () => {
    const s = new Simulation(4, 21 * DAY + hm(6), 'delovoy');
    const student = s.residents.find((r) => r.kind === 'student')!;
    const study = student.weekday.find((entry) => entry.activity === 'study')!;
    s.advance(study.start - s.minute + 1);

    const entry = currentEntry(student.schedule, s.minute);
    expect(entry).toMatchObject({ placeId: 'park', activity: 'walk' });
    expect(student.entry).toBe(entry);
    s.advance(1);
    expect(student.entry).toBe(entry);
    s.applyDaySchedules();
    expect(currentEntry(student.schedule, s.minute)).toBe(entry);

    const restored = Simulation.restore(JSON.parse(JSON.stringify(s.serialize())))!;
    const sameStudent = restored.residents[student.id];
    expect(sameStudent.entry).toBe(currentEntry(sameStudent.schedule, restored.minute));
    expect(sameStudent.path).toEqual(student.path);
  });

  it('в новогодние праздники — зима, что бы ни показывал игровой год: веранда сложена, летнего меню нет', () => {
    const s = new Simulation(4);
    s.openCafe('cafe');
    s.cash = 1e6;
    s.buyVeranda();
    toDay(s, 16);
    s.weather = { ...s.weather, kind: 'sunny' };
    expect(s.season).toBe('summer');
    expect(s.verandaOpen).toBe(true);
    s.setHoliday(true);
    expect(s.season).toBe('winter');
    expect(s.verandaOpen).toBe(false);
    expect(s.inSeason('icecream')).toBe(false);
    expect(s.monthName).not.toBe('июнь');
  }, 120_000);
});
