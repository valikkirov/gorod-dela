import { describe, expect, it } from 'vitest';
import {
  canWriteVkCloud,
  joinVkChunks,
  parseVkChunkCount,
  shouldLoadVkCloud,
  splitVkChunks,
} from '../src/game/vkCloudSafety';

describe('VK cloud: fail-closed safety', () => {
  it('не разрешает перезапись облака до успешного начального чтения', () => {
    expect(canWriteVkCloud('pending')).toBe(false);
    expect(canWriteVkCloud('failed')).toBe(false);
    expect(canWriteVkCloud('conflict')).toBe(false);
    expect(canWriteVkCloud('ready')).toBe(true);
  });

  it('отличает отсутствие облака от битого заголовка', () => {
    expect(parseVkChunkCount(undefined)).toBe(0);
    expect(parseVkChunkCount('')).toBe(0);
    expect(parseVkChunkCount('0')).toBe(0);
    expect(parseVkChunkCount('2')).toBe(2);
    for (const invalid of ['NaN', '-1', '1.5', '9999', 'oops']) {
      expect(() => parseVkChunkCount(invalid)).toThrow();
    }
  });

  it('не интерпретирует неполное облачное сохранение как новую игру', () => {
    expect(joinVkChunks(['part-a', 'part-b'], 2)).toBe('part-apart-b');
    expect(() => joinVkChunks(['part-a', ''], 2)).toThrow();
    expect(() => joinVkChunks(['part-a', undefined], 2)).toThrow();
    expect(() => joinVkChunks(['part-a'], 2)).toThrow();
  });

  it('точно разбивает содержимое по частям и собирает обратно', () => {
    const raw = 'ABC123\\nТестовая строка 🚃 '.repeat(400);
    const chunks = splitVkChunks(raw, 4000);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.every((v) => v.length <= 4000)).toBe(true);
    expect(chunks.join('')).toBe(raw);
    expect(() => splitVkChunks(raw, 0)).toThrow();
  });

  it('день 13 из облака важнее нового дня 1 на телефоне даже при иной метке', () => {
    expect(shouldLoadVkCloud('13', 1, '1000', 2000)).toBe(true);
    expect(shouldLoadVkCloud('1', 13, '9999', 1000)).toBe(false);
  });

  it('в пределах одного дня учитывает время, но не принимает испорченные метаданные', () => {
    expect(shouldLoadVkCloud('4', 4, '2000', 1000)).toBe(true);
    expect(shouldLoadVkCloud('4', 4, '1000', 2000)).toBe(false);
    expect(() => shouldLoadVkCloud('bad', 4, '1000', 2000)).toThrow();
    expect(() => shouldLoadVkCloud('4', 4, 'broken', 2000)).toThrow();
  });
});
