import { describe, expect, it } from 'vitest';
import { advice, nextTarget } from '../src/game/lessonAdvice';
import { mentor, resumeLesson } from '../src/game/coachStory';
import { PREMISES } from '../src/sim/economy';
import { effectiveGameSpeed, paceForCoachStep } from '../src/game/coachPace';

const friday = {
  guests: 42,
  profit: 3646,
  missed: { 'no-item': 51, closed: 49, queue: 32 },
  missingKinds: { lunch: 51 },
};
const kiosk = PREMISES.kiosk.kinds;
describe('Моё первое дело', () => {
  it('показывает спрос на обеды и ведёт киоск к графику', () => {
    const a = advice(friday, kiosk, []);
    expect(a).toMatchObject({ cause: 'no-item', n: 51, to: 'hours' });
    expect(a.detail).toContain('49');
    expect(a.detail).toContain('Обеды');
  });
  it('различает кафе с плитой и без неё', () => {
    expect(advice(friday, PREMISES.cafe.kinds, []).detail).toContain('оборудование');
    expect(advice(friday, PREMISES.cafe.kinds, ['stove']).detail).not.toContain('оборудование');
  });
  it('не предлагает невозможное действие при одной причине', () => {
    expect(advice({ ...friday, missed: { 'no-item': 7 } }, kiosk, []).to).toBeUndefined();
  });
  it('при равенстве выбирает доступную цель и сохраняет раздельные причины', () => {
    expect(advice({ ...friday, missed: { 'no-item': 5, queue: 5, 'no-time': 4 } }, kiosk, [])).toMatchObject({
      to: 'staff',
      n: 5,
    });
  });
  it('не выдумывает продажи или прибыль', () => {
    const a = advice({ ...friday, guests: 0, profit: -900, missed: {} }, kiosk, []);
    expect(a.result).toContain('900');
    expect(a.to).toBe('hours');
    expect(advice({ ...friday, profit: 0, missed: {} }, kiosk, []).result).toContain('ноль');
  });
  it('для рабочего выходного и следующего понедельника разные цели', () => {
    expect(nextTarget(19, () => true, 70, 40)).toContain('40');
    expect(nextTarget(19, (d) => d < 5, 70, 40)).toContain('70');
    expect(nextTarget(19, () => false, 70, 40)).toContain('Нет рабочих');
  });
  it('возвращает к темам без аренды и ожидания первой продажи', () => {
    expect(resumeLesson({ seed: 8, day: 19, replay: true, step: 'stock' }, 8, 20, true)).toBe('topics');
    expect(mentor('stock').id).toBe('marina');
    expect(mentor('reaction').id).toBe('lesha');
  });
  it('защищает чтение и не отменяет ручную паузу', () => {
    for (const id of ['topics', 'detail', 'memory', 'guess', 'venue', 'reaction', 'quiet']) {
      expect(effectiveGameSpeed(2, paceForCoachStep(id), false)).toBe(0);
    }
    expect(effectiveGameSpeed(0, paceForCoachStep('wait'), false)).toBe(0);
  });
});
