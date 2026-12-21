import { describe, it, expect } from 'vitest';
import { chooseVkSave, vkInterval, VkWriteBudget } from '../src/game/vkProgress';

const sample = (day: number, minute: number, cash: number, seed = 1) =>
  JSON.stringify({ main: { day, time: (day - 1) * 1440 + minute, cash, seed } });
const desktop = sample(19, 515, 339338);
const phone = sample(19, 496, 338698);

describe('VK-06 · игровое время', () => {
  it('день 19, 08:35 имеет приоритет над 08:16 в обоих направлениях', () => {
    expect(chooseVkSave(desktop, phone, 19)).toBe('local');
    expect(chooseVkSave(phone, desktop, 19)).toBe('cloud');
  });
  it('сравнивает дни и не считает большую кассу доказательством прогресса', () => {
    expect(chooseVkSave(desktop, sample(18, 1439, 900000), 18)).toBe('local');
    expect(chooseVkSave(desktop, sample(20, 0, 0), 20)).toBe('cloud');
  });
  it('различает первый вход, совпадение и две версии на паузе', () => {
    expect(chooseVkSave(null, desktop, 19)).toBe('cloud');
    expect(chooseVkSave(desktop, desktop, 19)).toBe('same');
    expect(chooseVkSave(desktop, sample(19, 515, 1), 19)).toBe('conflict');
    expect(chooseVkSave(desktop, sample(20, 40, 1, 7), 20)).toBe('conflict');
  });
  it('отклоняет несовместимые метаданные и повреждённое время', () => {
    expect(() => chooseVkSave(desktop, phone, 18)).toThrow();
    expect(() => chooseVkSave(desktop, sample(19, NaN, 5), 19)).toThrow();
    expect(() => chooseVkSave(desktop, sample(19, 1441, 5), 19)).toThrow();
  });
  it('учитывает три служебных ключа и оставляет запас для срочной записи', () => {
    expect(vkInterval(1)).toBe(30000);
    expect(vkInterval(3)).toBe(30000);
    expect(vkInterval(7)).toBe(50000);
    const budget = new VkWriteBudget();
    for (let i = 0; i < 120; i++) expect(budget.reserve(i * 30000, 6, false)).toBe(true);
    expect(budget.reserve(3599999, 6, false)).toBe(false);
    expect(budget.reserve(3599999, 6, true)).toBe(true);
    expect(budget.reserve(3599999, 175, true)).toBe(false);
    expect(budget.reserve(3600001, 174, true)).toBe(true);
  });
});

describe('VK · время сравнимо только внутри партии', () => {
  const old = sample(20, 381, 339824);
  const fresh = sample(1, 401, 350000);
  const tag = (src: string, runId: unknown) => JSON.stringify({ ...JSON.parse(src), runId });

  it('отделяет новый день 1 от дня 20 с тем же seed в обоих направлениях', () => {
    expect(chooseVkSave(tag(old, 'a'), tag(fresh, 'b'), 1)).toBe('conflict');
    expect(chooseVkSave(tag(fresh, 'b'), tag(old, 'a'), 20)).toBe('conflict');
    expect(chooseVkSave(old, tag(fresh, 'b'), 1)).toBe('conflict');
    expect(chooseVkSave(tag(fresh, 'b'), old, 20)).toBe('conflict');
  });

  it('сохраняет обычное сравнение внутри одной партии', () => {
    expect(chooseVkSave(tag(old, 'a'), tag(fresh, 'a'), 1)).toBe('local');
    expect(chooseVkSave(tag(fresh, 'a'), tag(old, 'a'), 20)).toBe('cloud');
    expect(chooseVkSave(null, tag(old, 'a'), 20)).toBe('cloud');
  });

  it('отклоняет повреждённую метку', () => {
    for (const id of ['', null, 42, {}, 'a'.repeat(97)]) {
      expect(() => chooseVkSave(null, tag(old, id), 20)).toThrow();
    }
  });
});
