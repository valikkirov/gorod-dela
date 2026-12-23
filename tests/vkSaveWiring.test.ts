import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { City } from '../src/sim/city';

vi.mock('../src/game/platform', () => ({
  IS_PORTAL: true,
  PLATFORM: 'vk',
  clearCloud: vi.fn(),
  savedLocally: vi.fn(),
  takeCloudSave: vi.fn(() => null),
}));

import { saveKeyFor } from '../src/game/challenge';
import { KEY, loadGame, saveGame } from '../src/game/save';
import { savedLocally, takeCloudSave } from '../src/game/platform';

describe('VK-06: обычное сохранение должно использовать облачный мост', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal('localStorage', {
      getItem: vi.fn(() => null),
      setItem: vi.fn(),
      removeItem: vi.fn(),
    });
  });

  it('переданный main.ts ключ совпадает с условием облачного сохранения', () => {
    expect(saveKeyFor(false)).toBe(KEY);
  });

  it('автосохранение основной игры вызывает мост, а не только localStorage', () => {
    const city = {
      main: { today: 13 },
      serialize: () => ({ city: 1, main: { day: 13 } }),
    } as unknown as City;
    saveGame(city, saveKeyFor(false));
    expect(savedLocally).toHaveBeenCalledOnce();
    expect(savedLocally).toHaveBeenCalledWith(
      expect.any(String),
      false,
      13,
    );
  });

  it('загрузка основной игры обращается к cloudSave до локального fallback', () => {
    loadGame(saveKeyFor(false));
    expect(takeCloudSave).toHaveBeenCalledOnce();
  });

  it('в изолированном испытании облако основной игры не используется', () => {
    const city = {
      main: { today: 13 },
      serialize: () => ({ city: 1, main: { day: 13 } }),
    } as unknown as City;
    saveGame(city, saveKeyFor(true));
    expect(savedLocally).not.toHaveBeenCalled();
    loadGame(saveKeyFor(true));
    expect(takeCloudSave).not.toHaveBeenCalled();
  });
});
