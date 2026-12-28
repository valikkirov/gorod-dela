import { expect, test } from 'vitest';
import { playerScope } from '../src/game/yandexOwner';

const scope = (id: string, signed = true) => playerScope({getUniqueID: () => id,isAuthorized: () => signed});
test('010 opaque user IDs cannot alias a guest, metadata key or encoded ID', () => {
  const ids = ['A','a','A:ya-before-reset','A%3Aya-before-reset','Иван','A '];
  const keys = ids.flatMap(id => [scope(id),scope(id,false)]);
  expect(new Set(keys).size).toBe(keys.length);
  expect(keys).not.toContain(scope('A') + ':ya-before-reset');
});
test('010 missing identity cannot select the shared save', () => {
  expect(() => scope(' ')).toThrow();
  expect(() => scope('')).toThrow();
  expect(() => playerScope({getUniqueID: () => 'A',isAuthorized: () => undefined as unknown as boolean})).toThrow();
});
