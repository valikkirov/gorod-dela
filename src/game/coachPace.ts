/** Темп первого опыта: город живёт медленно, решения принимаются без расхода игрового времени. */
export type CoachPace = 'observe' | 'inspect' | 'play';

/** Этапы, при которых обучающий помощник временно удерживает симуляцию. */
export function paceForCoachStep(step: string): CoachPace {
  if (step === 'resident') return 'observe';
  if (
    [
      'topics',
      'guess',
      'venue',
      'reaction',
      'quiet',
      'detail',
      'memory',
      'again',
      'card',
      'open',
      'menu',
      'price',
      'speed',
      'first',
      'stock',
      'stockResult',
      'plan',
      'report',
    ].includes(step)
  )
    return 'inspect';
  return 'play';
}

/** Важно: пауза площадки и ручная пауза игрока всегда старше обучающего темпа. */
export function effectiveGameSpeed(requested: number, pace: CoachPace, platformPaused: boolean): number {
  if (platformPaused || requested <= 0) return 0;
  if (pace === 'inspect') return 0;
  if (pace === 'observe') return Math.min(requested, 1) * 0.25;
  return requested;
}
