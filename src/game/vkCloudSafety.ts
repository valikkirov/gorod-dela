/** Защита облачных сохранений VK при ошибках SDK и переключении устройств.
 * Чистые функции: без обращения к VK Bridge, localStorage и данным игрока.
 */

export type VkCloudReadState = 'pending' | 'ready' | 'synced' | 'failed' | 'conflict';

export const VK_MAX_SAVE_CHUNKS = 64;

/** Пустой заголовок разрешён для нового аккаунта, повреждённый — нет. */
export function parseVkChunkCount(value: unknown): number {
  if (value === undefined || value === null || value === '') return 0;
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < 0 || n > VK_MAX_SAVE_CHUNKS) {
    throw new Error('Invalid VK cloud save chunk count');
  }
  return n;
}

/** Пустой/недостающий кусок — повреждённая копия, а не повод начать новый город. */
export function joinVkChunks(parts: Array<string | undefined>, count: number): string {
  if (!Number.isSafeInteger(count) || count <= 0 || parts.length !== count) {
    throw new Error('Invalid VK cloud save part count');
  }
  if (parts.some((part) => !part)) throw new Error('Incomplete VK cloud save');
  return parts.join('');
}

/** Вместо RegExp разрезаем base64 детерминированно, без потери переводов строк. */
export function splitVkChunks(value: string, chunkSize: number): string[] {
  if (!Number.isSafeInteger(chunkSize) || chunkSize <= 0) throw new Error('Invalid VK chunk size');
  const chunks: string[] = [];
  for (let i = 0; i < value.length; i += chunkSize) chunks.push(value.slice(i, i + chunkSize));
  if (chunks.length > VK_MAX_SAVE_CHUNKS) throw new Error('VK save is too large');
  return chunks;
}

/** Приоритет имеет более развитая игра, а внутри одного дня — свежая метка. */
export function shouldLoadVkCloud(
  remoteDay: unknown,
  localDay: number,
  remoteAt: unknown,
  localAt: number,
): boolean {
  const day = Number(remoteDay);
  const at = Number(remoteAt);
  if (!Number.isFinite(day) || day < 0 || !Number.isFinite(at) || at <= 0) {
    throw new Error('Invalid VK cloud save metadata');
  }
  if (day !== localDay) return day > localDay;
  return at > localAt;
}

/** Если начальное чтение облака не было успешным, клиент не имеет права его перезаписывать. */
export function canWriteVkCloud(status: VkCloudReadState): boolean {
  return status === 'ready' || status === 'synced';
}


/** VK Bridge плохо переносит параллельные StorageSet на одном user/app.
 * Пишем каждый ключ последовательно. Только после всех частей — метаданные.
 * Старые лишние части очищаем ПОСЛЕ смены числа частей: при обрыве
 * так меньше вероятность потерять читаемый заголовок.
 * Полная атомарность при обрыве между перезаписью части и commit ещё не достигнута.
 */
export async function commitVkChunks(
  set: (key: string, value: string) => Promise<unknown>,
  keys: { n: string; at: string; day: string; part: (i: number) => string },
  chunks: string[],
  previousCount: number,
  savedAt: number,
  day: number,
): Promise<void> {
  if (
    !Number.isSafeInteger(previousCount) || previousCount < 0 || previousCount > VK_MAX_SAVE_CHUNKS
    || chunks.length > VK_MAX_SAVE_CHUNKS
    || !Number.isFinite(savedAt) || savedAt < 0
    || !Number.isSafeInteger(day) || day < 0
    || chunks.some((chunk) => !chunk)
  ) {
    throw new Error('Invalid VK cloud write metadata');
  }
  for (let i = 0; i < chunks.length; i++) {
    await set(keys.part(i), chunks[i]);
  }
  await set(keys.at, String(savedAt));
  await set(keys.day, String(day));
  await set(keys.n, String(chunks.length));
  for (let i = chunks.length; i < previousCount; i++) {
    await set(keys.part(i), '');
  }
}
