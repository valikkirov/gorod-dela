import { dayNumber } from '../sim/clock';

export interface VkProgress {
  runId?: string;
  day: number;
  time: number;
  cash: number;
  seed: number;
}

/** Сравниваем часы симуляции, а не часы двух устройств. Поддерживаем и старый SaveData. */
export function vkProgress(json: string, expectedDay?: number): VkProgress {
  const data = JSON.parse(json);
  const { day, time, cash, seed } = data.main ?? data;
  if (!Number.isSafeInteger(day) || day < 1 || !Number.isFinite(time) || dayNumber(time) !== day ||
      !Number.isFinite(cash) || !Number.isSafeInteger(seed) || (expectedDay !== undefined && day !== expectedDay)) {
    throw new Error('Invalid VK progress');
  }
  const { runId } = data;
  if (runId !== undefined && (typeof runId !== 'string' || !/^[a-zA-Z0-9_-]{1,96}$/.test(runId))) {
    throw new Error('Invalid VK run ID');
  }
  return { day, time, cash, seed, runId };
}

export function chooseVkSave(local: string | null, remote: string, day: number) {
  const cloud = vkProgress(remote, day);
  if (!local) return 'cloud';
  if (local === remote) return 'same';
  const here = vkProgress(local);
  // При равном времени могли измениться цена, склад или персонал.
  if (here.runId !== cloud.runId || here.seed !== cloud.seed || here.time === cloud.time) return 'conflict';
  return here.time > cloud.time ? 'local' : 'cloud';
}

// Внутренний бюджет QA, не гарантия квоты VK. Учитываем части, три метаданных
// и обнуление старых частей. Резерв оставляем для паузы и ручной записи.
export function vkInterval(parts: number): number {
  return Math.max(30_000, (parts + 3) * 5_000);
}

export class VkWriteBudget {
  private calls: { at: number; count: number }[] = [];

  reserve(at: number, count: number, urgent: boolean): boolean {
    this.calls = this.calls.filter(c => at - c.at < 3_600_000);
    if (this.calls.reduce((sum, c) => sum + c.count, count) > (urgent ? 900 : 720)) return false;
    this.calls.push({ at, count });
    return true;
  }
}
