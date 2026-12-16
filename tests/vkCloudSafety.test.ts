import { describe, expect, it } from 'vitest';
import {
  canWriteVkCloud,
  commitVkChunks,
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
    expect(canWriteVkCloud('synced')).toBe(true);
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

  it('VK StorageSet выполняется строго последовательно, а счётчик частей меняется после записи данных', async () => {
    const calls: string[] = [];
    let concurrent = 0;
    let peak = 0;
    const set = async (key: string, value: string) => {
      concurrent++;
      peak = Math.max(peak, concurrent);
      await Promise.resolve();
      calls.push(`${key}=${value}`);
      concurrent--;
    };
    const keys = { n: 'gdqa_n', at: 'gdqa_at', day: 'gdqa_day', part: (i: number) => `gdqa_${i}` };
    await commitVkChunks(set, keys, ['part1', 'part2'], 3, 1000, 13);
    expect(peak).toBe(1);
    expect(calls).toEqual([
      'gdqa_0=part1', 'gdqa_1=part2',
      'gdqa_at=1000', 'gdqa_day=13', 'gdqa_n=2',
      'gdqa_2=',
    ]);
  });

  it('при сбое отправки части метаданные не обновляются и запись прерывается', async () => {
    const calls: string[] = [];
    const set = async (key: string, _value: string) => {
      calls.push(key);
      if (key === 'gdqa_1') throw new Error('StorageSet failed');
    };
    const keys = { n: 'gdqa_n', at: 'gdqa_at', day: 'gdqa_day', part: (i: number) => `gdqa_${i}` };
    await expect(commitVkChunks(set, keys, ['one', 'two'], 1, 2000, 5)).rejects.toThrow();
    expect(calls).toEqual(['gdqa_0', 'gdqa_1']);
    expect(calls).not.toContain('gdqa_n');
  });

  it('очистка облака не затрагивает старые части до переключения заголовка', async () => {
    const calls: string[] = [];
    const keys = { n: 'gdqa_n', at: 'gdqa_at', day: 'gdqa_day', part: (i: number) => `gdqa_${i}` };
    await commitVkChunks(async (k) => { calls.push(k); }, keys, [], 2, 3000, 0);
    expect(calls).toEqual(['gdqa_at', 'gdqa_day', 'gdqa_n', 'gdqa_0', 'gdqa_1']);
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
