import { IS_VK_QA, STORAGE_NS } from './vkQa';

const stages = {
  init: 'Подключение VK', read: 'Чтение при запуске', restore: 'Проверка города',
  before: 'Чтение перед записью', prepare: 'Подготовка записи', write: 'Запись',
  verify: 'Проверка записи', reset: 'Сброс', resetVerify: 'Проверка сброса',
  compare: 'Сравнение копий', manual: 'Сохранение из меню',
};
export type VkStage = keyof typeof stages;
const reasons = {
  client_error: 'Ошибка клиента VK', api_error: 'Ошибка API VK', auth_error: 'Ошибка авторизации VK',
  timeout: 'Истекло время ожидания', missing: 'Нет части сохранения', header: 'Неполный заголовок',
  changed: 'Копия изменилась при чтении', mismatch: 'Запись не совпала при проверке',
  invalid: 'Некорректное сохранение', large: 'Слишком большой снимок',
  quota: 'Не хватает места на устройстве', unknown: 'Причина не определена',
};
type Reason = keyof typeof reasons;
type Entry = { at: number; stage: VkStage; reason: Reason; code?: number };
let key = STORAGE_NS + ':diagnostics-v1';
export function scopeDiagnostics(owner: string) {
  key = STORAGE_NS + ':' + owner + ':diagnostics-v1';
  recent = undefined;
}
const limit = 6;
let recent: Entry[] | undefined;

// Не сохраняем исходные сообщения, параметры Bridge, ответы или данные города.
function classify(error: unknown): Pick<Entry, 'reason' | 'code'> {
  const e = error as { error_type?: unknown; error_data?: { error_code?: number } } | null;
  const reason = e?.error_type;
  if (reason === 'client_error' || reason === 'api_error' || reason === 'auth_error') {
    const code = e?.error_data?.error_code;
    return typeof code === 'number' && Number.isSafeInteger(code) && Math.abs(code) <= 999999
      ? { reason, code } : { reason };
  }
  if (error instanceof Error) {
    if (error.name === 'QuotaExceededError') return { reason: 'quota' };
    switch (error.message) {
      case 'init timeout':
      case 'VK cloud read timeout':
      case 'VK reset timeout':
      case 'VK timeout': return { reason: 'timeout' };
      case 'Missing VK storage key':
      case 'Incomplete VK cloud save': return { reason: 'missing' };
      case 'Incomplete VK header':
      case 'Invalid VK cloud save chunk count': return { reason: 'header' };
      case 'VK save changed during read': return { reason: 'changed' };
      case 'VK cloud verification mismatch':
      case 'VK reset verification mismatch': return { reason: 'mismatch' };
      case 'VK save is too large': return { reason: 'large' };
      case 'Invalid VK cloud save':
      case 'Invalid VK run ID':
      case 'Invalid VK progress':
      case 'Invalid VK snapshot':
      case 'Invalid VK city': return { reason: 'invalid' };
    }
  }
  return { reason: 'unknown' };
}

const validKey = (obj: object, value: unknown) =>
  typeof value === 'string' && Object.prototype.hasOwnProperty.call(obj, value);

function history(): Entry[] {
  if (recent) return recent;
  const entries: Entry[] = [];
  try {
    const data = JSON.parse(localStorage.getItem(key) ?? '[]');
    if (Array.isArray(data)) for (const item of data.slice(0, limit)) {
      if (!item || !Number.isSafeInteger(item.at) || item.at <= 0 || item.at > 8640000000000000 ||
          !validKey(stages, item.stage) || !validKey(reasons, item.reason)) continue;
      const { at, stage, reason, code } = item;
      entries.push({ at, stage, reason, code: Number.isSafeInteger(code) && Math.abs(code) <= 999999 ? code : undefined });
    }
  } catch { /* Журнал доступен в памяти даже без localStorage. */ }
  return recent = entries;
}

export function recordVkFailure(stage: VkStage, error: unknown): void {
  if (!IS_VK_QA) return;
  try {
    recent = [{ at: Date.now(), stage, ...classify(error) }, ...history()].slice(0, limit);
    localStorage.setItem(key, JSON.stringify(recent));
  } catch { /* Диагностика не должна менять обработку сбоя. */ }
}

export function vkReport(): string {
  if (!IS_VK_QA) return '';
  return history().map(({ at, stage, reason, code }) =>
    new Date(at).toISOString() + ' · ' + stages[stage] + ' · ' + reasons[reason] +
    (code === undefined ? '' : ' №' + code)).join('\n');
}

export function appendVkDiagnostics(box: HTMLElement): void {
  const report = vkReport();
  if (!report) return;
  const existing = box.querySelector('details');
  const text = 'VK QA v1 · UTC\n' + report;
  if (existing?.querySelector('textarea')?.value === text) return;
  const details = document.createElement('details');
  details.open = existing?.open ?? false;
  const summary = document.createElement('summary');
  summary.textContent = 'VK QA · Последние ошибки';
  const field = document.createElement('textarea');
  field.readOnly = true;
  field.rows = 4;
  field.style.cssText = 'display:block;width:100%;min-width:0;box-sizing:border-box;margin:8px 0;font-size:16px';
  field.setAttribute('aria-label', 'Отчёт VK QA');
  field.value = text;
  const copy = document.createElement('button');
  copy.type = 'button';
  copy.className = 'secondary';
  copy.textContent = 'Скопировать отчёт';
  copy.onclick = async () => {
    try {
      await navigator.clipboard.writeText(field.value);
      copy.textContent = 'Отчёт скопирован';
    } catch {
      field.focus();
      field.select();
      copy.textContent = 'Скопируй выделенный текст';
    }
  };
  details.append(summary, field, copy);
  if (existing) existing.replaceWith(details);
  else box.append(details);
}
