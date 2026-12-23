import { describe, expect, it } from 'vitest';
import { effectiveGameSpeed, paceForCoachStep } from '../src/game/coachPace';
import { placeCoachBubble } from '../src/game/coachLayout';

describe('темп обучения', () => {
  it('с первой подсказки защищает время и затем возвращает обычную скорость', () => {
    expect(paceForCoachStep('resident')).toBe('inspect');
    expect(effectiveGameSpeed(1, paceForCoachStep('resident'), false)).toBe(0);
    for (const step of ['card', 'open', 'menu', 'price', 'speed']) {
      expect(paceForCoachStep(step)).toBe('inspect');
      expect(effectiveGameSpeed(4, paceForCoachStep(step), false)).toBe(0);
    }
    expect(paceForCoachStep('guest')).toBe('play');
    expect(effectiveGameSpeed(2, paceForCoachStep('guest'), false)).toBe(2);
  });

  it('удерживает город на первой покупке и после подтверждения уважает ручную паузу', () => {
    for (const speed of [0, 1, 2, 4]) {
      expect(effectiveGameSpeed(speed, paceForCoachStep('first'), false)).toBe(0);
      expect(effectiveGameSpeed(speed, paceForCoachStep('wait'), false)).toBe(speed);
    }
  });

  it('не ускоряет улицу во время осмотра и уважает ручную паузу', () => {
    expect(effectiveGameSpeed(1, 'observe', false)).toBe(0.25);
    expect(effectiveGameSpeed(4, 'observe', false)).toBe(0.25);
    expect(effectiveGameSpeed(0, 'observe', false)).toBe(0);
  });

  it('пауза SDK приоритетнее обучения и обычного игрового времени', () => {
    for (const pace of ['observe', 'inspect', 'play'] as const) {
      expect(effectiveGameSpeed(2, pace, true)).toBe(0);
    }
  });
});

describe('позиция подсказки', () => {
  it('держит подсказку у правой границы карты, когда цель находится за ней', () => {
    const placement = placeCoachBubble(1410, 900, 340, 250, 140,
      { left: 1490, top: 720, width: 360, height: 110 });
    expect(placement.left + 340).toBe(1398);
    expect(placement.top + 250).toBeLessThanOrEqual(888);
  });
  it('на широком экране помещает подсказку слева от правой панели', () => {
    const target = { left: 1020, top: 350, width: 120, height: 45 };
    const placement = placeCoachBubble(1440, 900, 340, 140, 95, target);
    expect(placement.left + 340).toBeLessThan(target.left);
    expect(placement.top).toBeGreaterThanOrEqual(95);
  });

  it('не выходит за границы узкого телефона', () => {
    for (const target of [
      { left: 270, top: 170, width: 110, height: 42 },
      { left: 30, top: 700, width: 120, height: 44 },
      { left: 25, top: 380, width: 340, height: 350 },
    ]) {
      const placement = placeCoachBubble(390, 844, 340, 125, 108, target);
      expect(placement.left).toBeGreaterThanOrEqual(12);
      expect(placement.left + 340).toBeLessThanOrEqual(378);
      expect(placement.top).toBeGreaterThanOrEqual(108);
      expect(placement.top + 125).toBeLessThanOrEqual(832);
    }
  });
});
