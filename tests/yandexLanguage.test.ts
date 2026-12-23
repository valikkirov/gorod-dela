import { describe, expect, it } from 'vitest';
import { resolveYandexLanguage } from '../src/game/yandexLanguage';
describe('Yandex language', () => {
  it('uses SDK locale on the first launch ahead of URL and browser', () => {
    expect(resolveYandexLanguage(null, 'en', 'ru', 'ru')).toBe('en');
    expect(resolveYandexLanguage(null, 'ru', 'en', 'en')).toBe('ru');
  });
  it('preserves explicit manual RU/EN through a portal reload', () => {
    expect(resolveYandexLanguage('en', 'ru', 'ru', 'ru')).toBe('en');
    expect(resolveYandexLanguage('ru', 'en', 'en', 'en')).toBe('ru');
  });
  it('falls back when SDK is unavailable or unsupported', () => {
    expect(resolveYandexLanguage(null, undefined, 'ru', 'en')).toBe('ru');
    expect(resolveYandexLanguage(null, 'tr', 'ru', 'ru')).toBe('en');
    expect(resolveYandexLanguage('bad', undefined, null, 'kk-KZ')).toBe('ru');
  });
});
