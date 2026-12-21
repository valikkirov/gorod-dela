import { describe, it, expect } from 'vitest';
import { mentor, nextIdea, resumeLesson } from '../src/game/coachStory';
import { paceForCoachStep } from '../src/game/coachPace';

describe('Сюжетное обучение', () => {
  it('показывает четырёх знакомых героев', () => {
    expect(['resident','open','price','report'].map(x => mentor(x).id)).toEqual(['zinaida','architect','lesha','marina']);
  });
  it('не заставляет старый город проходить подсказки заново', () => {
    expect(resumeLesson(null, 1, 19, true)).toBeNull();
    expect(resumeLesson({seed: 2, step: 'price', day: 1}, 1, 1, true)).toBeNull();
    expect(resumeLesson(null, 1, 1, false)).toBe('resident');
  });
  it('после выхода возвращает в нужный раздел', () => {
    const saved = {seed: 1, day: 1, step: 'price'};
    expect(resumeLesson(saved, 1, 1, true)).toBe('menu');
    expect(resumeLesson({...saved, step:'first'}, 1, 1, true)).toBe('stock');
    expect(resumeLesson({...saved, step:'wait'}, 1, 2, true)).toBe('report');
    expect(resumeLesson({...saved, day:2}, 1, 1, true)).toBeNull();
  });
  it('восстанавливает карточку только для прежнего жителя в той же смене', () => {
    const card = { seed: 8, day: 1, step: 'card', residentId: 0 };
    expect(resumeLesson(card, 8, 1, false)).toBe('card');
    expect(resumeLesson(card, 9, 1, false)).toBe('resident');
    expect(resumeLesson(card, 8, 2, false)).toBe('resident');
    expect(resumeLesson({ ...card, residentId: undefined }, 8, 1, false)).toBe('resident');
    expect(resumeLesson({ ...card, residentId: -1 }, 8, 1, false)).toBe('resident');
    expect(resumeLesson(card, 8, 1, true)).toBeNull();
  });
  it('учитывает прежнее решение, старые сохранения и смену дня', () => {
    const stock = { seed: 8, day: 1, step: 'stockResult' };
    const decided = { ...stock, decision: { kind: 'leave' } } as const;
    expect(resumeLesson(stock, 8, 1, true)).toBe('stock');
    expect(resumeLesson(decided, 8, 1, true)).toBe('stockResult');
    expect(resumeLesson(decided, 8, 2, true)).toBe('report');
    expect(resumeLesson(decided, 7, 1, true)).toBeNull();
    expect(resumeLesson({ ...decided, replay: true }, 8, 1, true)).toBe('topics');
  });
  it('даёт время для решения', () => {
    for (const id of ['stock','stockResult','plan','report']) expect(paceForCoachStep(id)).toBe('inspect');
  });
  it('отличает отсутствие блюда от нехватки запаса и учитывает очередь', () => {
    const r = {guests: 2, profit: 10};
    expect(nextIdea({...r, missed: {'no-item': 3, 'out-of-stock': 1}})).toContain('меню');
    expect(nextIdea({...r, missed: {'out-of-stock': 4}})).toContain('запас');
    expect(nextIdea({...r, missed: {queue: 2, 'no-time': 2, expensive: 3}})).toContain('смены');
    expect(nextIdea({guests:0,profit:-5,missed:{}})).toContain('без продаж');
  });
});
