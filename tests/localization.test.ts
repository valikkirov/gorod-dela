import { neighbourMessage, reportEvent, reportNews } from '../src/sim/reportText';
import { afterEach, describe, expect, it } from 'vitest';
import { EN } from '../src/i18n/en';
import { setLang, decimal, tr, verbatim, missing } from '../src/sim/i18n';
import { CATALOG, menuItemLabel } from '../src/sim/cafe';
import { PREMISES } from '../src/sim/economy';
import { INGREDIENTS } from '../src/sim/stock';
import { MILESTONES } from '../src/sim/milestones';
import { DISTRICTS } from '../src/sim/world';
import { City } from '../src/sim/city';
import { Simulation } from '../src/sim/simulation';

describe('GD-YA-FIX-004 live localization', () => {
  afterEach(() => setLang('ru'));
  it('switches pre-imported labels and leaves pre-existing stored items and custom names unchanged', () => {
    setLang('ru', EN);
    const sim = new Simulation(42);
    const city = new City(sim);
    expect(sim.openCafe('kiosk')).toBe(true);
    const item = sim.cafe.item('americano')!;
    const original = item.name;
    const ru = [CATALOG[0].name, INGREDIENTS[1].name, PREMISES.kiosk.name, MILESTONES[0].title];
    expect(menuItemLabel(item)).toBe('Американо');
    const before = JSON.stringify(city.serialize());
    setLang('en', EN);
    expect([CATALOG[0].name, INGREDIENTS[1].name, PREMISES.kiosk.name, MILESTONES[0].title]).not.toEqual(ru);
    expect(menuItemLabel(item)).toBe('Americano');
    expect(INGREDIENTS[1].name).toBe('Milk');
    expect(sim.cafe.title).toBe('Your kiosk');
    expect(item.name).toBe(original);
    expect(JSON.stringify(city.serialize())).toBe(before);
    setLang('ru', EN);
    expect([CATALOG[0].name, INGREDIENTS[1].name, PREMISES.kiosk.name, MILESTONES[0].title]).toEqual(ru);
    sim.cafe.rename('Молоко');
    setLang('en', EN);
    expect(sim.cafe.title).toBe('Молоко');
    expect(tr`${verbatim(sim.cafe.title)}`).toBe('Молоко');
  });
  it('localizes every existing map place, stock label and achievement title', () => {
    setLang('en', EN);
    for (const district of Object.values(DISTRICTS)) {
      expect(district.name).not.toMatch(/[А-Яа-яЁё]/);
      for (const p of district.places) expect(p.name).not.toMatch(/[А-Яа-яЁё]/);
    }
    for (const item of INGREDIENTS) expect(item.name).not.toMatch(/[А-Яа-яЁё]/);
    for (const item of MILESTONES) expect(item.title).not.toMatch(/[А-Яа-яЁё]/);
    expect([...missing]).toEqual([]);
  });
  it('formats decimal display in both languages', () => {
    setLang('ru', EN);
    expect(decimal(1234.5, 1)).toMatch(/1\s234,5/);
    setLang('en', EN);
    expect(decimal(1234.5, 1)).toBe('1,234.5');
  });
});

describe('GD-YA-FIX-005 saved reports and district paper', () => {
  afterEach(() => setLang('ru'));
  it('renders built-in first names and gendered news in either direction', () => {
    setLang('en', EN);
    const lines = ['Лёша впервые зашёл', 'Нина теперь в постоянных гостях', 'Марина теперь в постоянных гостях'];
    const translated = lines.map(reportNews);
    expect(translated).toEqual(['Leo came in for the first time', 'Nina is now a regular', 'Claire is now a regular']);
    setLang('ru', EN);
    expect(translated.map(reportNews).map(s => s.replace(/\u00a0/g, ' '))).toEqual(lines.map(s => s.replace(/\u00a0/g, ' ')));
  });
  for (const name of ['Ульяна','Борис']) for (const good of [true,false]) for (const count of [0,6]) {
    it('round trips ' + [name,good,count].join('/'), () => {
      setLang('ru', EN);
      const original = neighbourMessage(name,good,count);
      setLang('en', EN);
      const en = reportEvent(original);
      expect(en).not.toMatch(/[а-яё]/i);
      expect(en).toContain(name === 'Ульяна' ? 'Lucy' : 'Ben');
      if (count) expect(en).toContain('6');
      setLang('ru', EN);
      expect(reportEvent(en)).toEqual(original);
    });
  }
  it('leaves unrecognised historical records alone', () => {
    setLang('en', EN);
    expect(reportNews('Имярек впервые зашёл')).toBe('Имярек впервые зашёл');
    expect(reportEvent('💬 Ульяна рассказала неизвестную историю')).toBe('💬 Ульяна рассказала неизвестную историю');
    expect(reportNews('Заметка о кафе «Луна QA»')).toBe('Заметка о кафе «Луна QA»');
  });
});
