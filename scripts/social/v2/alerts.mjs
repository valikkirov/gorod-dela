import { randomUUID } from 'node:crypto';
import { alias, check, digest, iso } from './common.mjs';
import { telegram } from './adapters/telegram.mjs';
import { BarrierFailure } from './adapters/http.mjs';
import { isMockIO } from './adapters/mock.mjs';

const healthText = {
  heartbeat_missing: 'Нет сигнала от воркера', database_error: 'Журнал недоступен',
  backup_failed: 'Ошибка резервной копии', worker_error: 'Ошибка воркера',
  clock_error: 'Проверить часы', access_expiring: 'Истекает разрешение теста',
};

export function alertStatus(state) {
  const a = state.telegramAlert;
  return a?.attempt ? { status: 'needs_review', attempt: a.attempt } : null;
}

// A separate bot receives a single redacted summary. No post, URL, destination,
// operator, external ID, or server error is interpolated into the outgoing text.
export async function alertTelegram(store, io, report, clock = Date.now) {
  if (!io.alertJob || report.paused || io.signal?.aborted) return;
  const state = store.read();
  const allowed = store.assertCurrent ? state.profile === 'mock' && isMockIO(io) : state.profile === 'staging' && io.staging;
  check(allowed && state.id === io.storeId, 'alert store mismatch');
  if (state.paused) return;
  const issues = report.rows.filter(r => ['needs_review', 'blocked', 'expired', 'partial', 'retry_wait'].includes(r.status));
  const health = (report.health ?? []).filter(k => Object.hasOwn(healthText, k));
  const empty = report.queueEmpty || !report.rows.length;
  const signature = digest([io.bindings[io.alertJob.targetId].destination,
    issues.map(r => [r.key, r.status, r.reason]), empty, health]);
  const last = state.telegramAlert;
  if (last?.attempt) return 'needs_review';
  if (!issues.length && !health.length && !empty) {
    if (last) await store.transaction(s => { if (!s.telegramAlert?.attempt) delete s.telegramAlert; });
    return;
  }
  if (last?.signature === signature) return 'unchanged';
  const c = report.counts;
  const text = health.length ? health.map(k => healthText[k]).join('\n') : issues.length ? [
    empty ? 'Автопостинг · тест. Очередь пуста.' : 'Автопостинг · тест',
    'Нужна сверка — ' + c.needs_review, 'Заблокировано — ' + c.blocked,
    'Частично — ' + c.partial, 'Просрочено — ' + c.expired, 'Ожидают повтора — ' + c.retry_wait,
  ].join('\n') : 'Автопостинг · тест. Очередь пуста.';
  const attempt = randomUUID();
  const job = io.alertJob;
  let started = false;
  async function before(write) {
    check(!io.signal?.aborted && !store.read().paused, 'alerts stopped');
    if (!write) return;
    await store.transaction((s, emit) => {
      check(!s.paused && !s.telegramAlert?.attempt && s.telegramAlert?.signature !== signature, 'alert suppressed');
      const now = clock();
      s.telegramAlert = { signature, attempt, until: now + job.retry.timeoutMs * 2 };
      emit({ type: 'alert_started', attempt, at: iso(now) });
    });
    started = true;
    if (!store.assertCurrent) return;
    await store.assertCurrent();
    return () => {
      const current = store.read();
      const now = clock();
      check(isMockIO(io) && current.id === io.storeId && !current.paused && !current.recoveryHold &&
        current.telegramAlert?.attempt === attempt && current.telegramAlert.signature === signature &&
        current.lastClock <= now && now < current.telegramAlert.until, 'remote alert no longer permitted');
      store.guard();
    };
  }
  let outcome;
  try {
    await telegram.executeStep({ io, job, before, clock, step: { method: 'sendMessage', text } });
    outcome = 'sent';
  } catch (error) {
    if (error instanceof BarrierFailure) throw error.cause;
    if (!started) return 'unavailable';
    outcome = 'needs_review';
  }
  await store.transaction((s, emit) => {
    check(s.telegramAlert?.attempt === attempt, 'alert attempt changed');
    if (outcome === 'sent') s.telegramAlert = { signature };
    emit({ type: 'alert_result', attempt, at: iso(clock()), outcome });
  });
  return outcome;
}

export function resolveAlert(store, { attempt, action, by }, now) {
  alias(by);
  return store.transaction((state, emit) => {
    const last = state.telegramAlert;
    check(attempt && last?.attempt === attempt && now >= last.until &&
      ['delivered', 'absent'].includes(action), 'check alert attempt, timeout and outcome');
    if (action === 'delivered') state.telegramAlert = { signature: last.signature };
    else delete state.telegramAlert;
    emit({ type: 'alert_verified', attempt, action, by, at: iso(now) });
  });
}
