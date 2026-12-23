import { describe, expect, it } from 'vitest';
import { mentor, resumeLesson } from '../src/game/coachStory';
import { paceForCoachStep } from '../src/game/coachPace';

describe('lesson speakers and checkpoints', () => {
  it('pauses the price response before the architect step', () => {
    expect(mentor('reaction').id).toBe('lesha');
    expect(mentor('speed').id).toBe('architect');
    expect(paceForCoachStep('reaction')).toBe('inspect');
  });
  it('pauses the report memory and safely restores the report', () => {
    expect(mentor('report').id).toBe('marina');
    expect(mentor('memory').id).toBe('zinaida');
    expect(paceForCoachStep('reportMemory')).toBe('inspect');
    expect(resumeLesson({ step: 'reportMemory', seed: 1, day: 2, guess: 'drink' }, 1, 2, true)).toBe('report');
  });
});
