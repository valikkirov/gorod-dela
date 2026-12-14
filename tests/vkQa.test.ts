import { describe, expect, it } from 'vitest';
import { localNamespaceForMode, vkCloudKeys } from '../src/game/vkQa';

describe('закрытая VK QA-сборка не трогает prod-сохранения', () => {
  it('облачные ключи prod остаются прежними', () => {
    const prod = vkCloudKeys(false);
    expect(prod.n).toBe('gd_n');
    expect(prod.at).toBe('gd_at');
    expect(prod.day).toBe('gd_day');
    expect(prod.part(0)).toBe('gd_0');
    expect(prod.part(25)).toBe('gd_25');
  });

  it('QA использует собственные ключи без пересечения с prod', () => {
    const prod = vkCloudKeys(false);
    const qa = vkCloudKeys(true);
    const keys = (v: typeof qa) => [v.n, v.at, v.day, ...Array.from({ length: 30 }, (_, i) => v.part(i))];
    for (const key of keys(qa)) {
      expect(key.startsWith('gdqa_')).toBe(true);
      expect(keys(prod)).not.toContain(key);
    }
  });

  it('локальные сохранения QA отделены от действующей игры', () => {
    expect(localNamespaceForMode(false)).toBe('gorod-dela');
    expect(localNamespaceForMode(true)).toBe('gorod-dela:vkqa');
    expect(`${localNamespaceForMode(true)}:save`).not.toBe(`${localNamespaceForMode(false)}:save`);
    expect(`${localNamespaceForMode(true)}:coach-done`).not.toBe(`${localNamespaceForMode(false)}:coach-done`);
  });
});
