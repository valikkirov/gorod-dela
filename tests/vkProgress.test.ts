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
