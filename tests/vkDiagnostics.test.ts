import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const data = new Map<string, string>();
const key = 'gorod-dela:vkqa:diagnostics-v1';
const load = () => import('../src/game/vkDiagnostics');

beforeEach(() => {
  vi.resetModules();
  vi.stubEnv('VITE_PLATFORM', 'vk');
  vi.stubEnv('VITE_VK_QA', '1');
  data.clear();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, value: string) => data.set(k, value),
  });
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe('Диагностика VK QA', () => {
  it('сохраняет только шесть последних кодов без полей ответа Bridge', async () => {
    const d = await load();
    for (let i = 1; i <= 8; ++i) {
      d.recordVkFailure('write', {
        error_type: 'api_error', error_data: { error_code: i, error_msg: 'PRIVATE', request_params: ['PRIVATE'] },
        request_id: 'PRIVATE',
      });
    }
    expect(data.size).toBe(1);
    expect(data.get(key)).not.toContain('PRIVATE');
    vi.resetModules();
    const lines = (await load()).vkReport().split('\n');
    expect(lines).toHaveLength(6);
    expect(lines[0]).toContain('Запись · Ошибка API VK №8');
    expect(lines[5]).toContain('№3');
  });

  it('отбрасывает произвольные строки и неизвестные поля при чтении и записи', async () => {
    data.set(key, JSON.stringify([
      { stage: 'read', reason: 'PRIVATE', at: 1 },
      { stage: '__proto__', reason: 'timeout', at: 1 },
      { stage: 'verify', reason: 'timeout', at: 1, code: 'PRIVATE', raw: 'PRIVATE' },
    ]));
    const d = await load();
    d.recordVkFailure('read', new Error('PRIVATE'));
    d.recordVkFailure('init', { error_type: 'auth_error', error_data: { error_code: 'PRIVATE' } });
    expect(d.vkReport()).toContain('Ошибка авторизации VK');
    expect(d.vkReport()).toContain('Проверка записи · Истекло время ожидания');
    expect(d.vkReport()).not.toContain('PRIVATE');
    expect(data.get(key)).not.toContain('PRIVATE');
  });

  it('работает в памяти при недоступном хранилище', async () => {
    vi.stubGlobal('localStorage', undefined);
    const d = await load();
    d.recordVkFailure('verify', new Error('VK cloud verification mismatch'));
    expect(d.vkReport()).toContain('Запись не совпала');
  });

  it.each([['vk', '0'], ['web', '1']])('выключена вне VK QA %s %s', async (platform, qa) => {
    vi.stubEnv('VITE_PLATFORM', platform);
    vi.stubEnv('VITE_VK_QA', qa);
    const d = await load();
    d.recordVkFailure('read', new Error('VK cloud read timeout'));
    expect(d.vkReport()).toBe('');
    expect(data.size).toBe(0);
  });
});
