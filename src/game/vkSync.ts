import { formatMoney } from '../sim/economy';
import { City } from '../sim/city';
import { dayNumber, formatClock } from '../sim/clock';
import { vkProgress } from './vkProgress';
import { retryVkSnapshot, vkRetryNote, VkResetAwaitingSave, keepVkLocal, lastVkSync, vkDelayed, VK_CONFLICT_KEY, readVkConflict, uploadVkSnapshot, vkStatus } from './platform';
import { appendVkDiagnostics, recordVkFailure } from './vkDiagnostics';
import { IS_VK_QA, SAVE_KEY, STORAGE_NS } from './vkQa';
import { canWriteVkCloud } from './vkCloudSafety';
import { backupOriginals, cloudIntegrityBlocked, guardLocalWrite, rememberLocalValue } from './saveIntegrity';

type Snapshot = Awaited<ReturnType<typeof readVkConflict>>;

// В записи и сравнении сумма переносится целиком, вместе со знаком валюты.
const snapshotCash = (cash: number): string => formatMoney(cash).replace(' ₽', ' ₽');

export function checkSnapshot(snapshot: Snapshot): string {
  const data = JSON.parse(snapshot.json);
  const city = data?.main ? City.restore(data) : null;
  if (!city || city.main.today !== snapshot.day || dayNumber(city.main.time) !== snapshot.day ||
      !Number.isFinite(city.main.cash)) throw new Error('Invalid VK city');
  return formatClock(city.main.time) + ' · ' + snapshotCash(city.main.cash);
}

/** До замены проверяем копию. При ошибке квоты не перезагружаем игру. */
export function installSnapshot(snapshot: Snapshot, current: string): void {
  if (!guardLocalWrite(SAVE_KEY) || cloudIntegrityBlocked(SAVE_KEY)) throw new Error('Original save is protected');
  if (vkStatus() !== 'conflict') throw new Error('Not in conflict');
  checkSnapshot(snapshot);
  if (!backupOriginals(SAVE_KEY, localStorage.getItem(SAVE_KEY))) throw new Error('Original backup failed');
  const backup = SAVE_KEY + ':before-vk-load';
  localStorage.setItem(backup, current);
  if (localStorage.getItem(backup) !== current) throw new Error('Local backup failed');
  localStorage.setItem(STORAGE_NS + ':savedAt', String(snapshot.at));
  localStorage.setItem(STORAGE_NS + ':savedDay', String(snapshot.day));
  localStorage.setItem(SAVE_KEY, snapshot.json);
  rememberLocalValue(SAVE_KEY, snapshot.json);
  localStorage.removeItem(VK_CONFLICT_KEY);
  window.dispatchEvent(new Event('gorod-dela:reset'));
}

async function timed<T>(task: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([task, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('VK timeout')), 20000);
    })]);
  } finally {
    clearTimeout(timer);
  }
}

// VK использует русский интерфейс независимо от языка браузера (game/lang.ts).
export function vkSyncMenu(city: City, open: () => void) {
  let busy = false;
  let message = '';
  let preview: Snapshot | undefined;
  let nextSave = 0;
  let original = '';
  const refresh = () => {
    const box = document.querySelector<HTMLElement>('.main-menu .vk-sync');
    if (!box) return;
    const conflict = vkStatus() === 'conflict';
    box.toggleAttribute('data-conflict', conflict);
    const label = document.createElement('strong');
    label.textContent = conflict ? 'Сохранения различаются' : 'Облако ВКонтакте';
    const note = document.createElement('span');
    note.textContent = message || (conflict
      ? 'Облако изменилось. Автозапись в него остановлена. Можно продолжить только на этом устройстве.'
      : canWriteVkCloud(vkStatus()) ? 'Сохрани игру перед сменой устройства.' : 'Облако недоступно. Проверь связь и открой игру заново.');
    const retry = vkRetryNote();
    if (retry && !busy && !message) note.textContent = retry + ' Повтори попытку перед сменой устройства.';
    const button = document.createElement('button');
    button.className = 'secondary';
    button.disabled = busy || (!retry && !conflict && (!canWriteVkCloud(vkStatus()) || Date.now() < nextSave));
    if (button.disabled) button.style.opacity = '0.55';
    button.textContent = busy ? 'Проверяем…' : retry ? 'Повторить сохранение' : conflict ? preview ? 'Загрузить и перезапустить' : 'Проверить облачную копию' : 'Сохранить в облако';
    button.onclick = () => void act();
    if (!retry && vkDelayed() && !busy && !conflict) note.textContent = 'Запись отложена. Перед сменой устройства дождись подтверждения.';
    // Обновление статуса не должно закрывать отчёт или сбрасывать выделение.
    let controls = box;
    if (IS_VK_QA) {
      controls = box.querySelector<HTMLElement>('[data-sync-controls]') ?? document.createElement('div');
      controls.dataset.syncControls = '';
      controls.style.display = 'contents';
      if (!controls.parentNode) box.prepend(controls);
    }
    controls.replaceChildren(label, note, button);
    const last = lastVkSync();
    if (last && !conflict) {
      const info = document.createElement('small');
      const clock = new Date(last.at).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
      info.textContent = 'Последняя синхронизация ' + clock + ' · день ' + last.day + ', ' +
        formatClock(last.time) + ' · ' + snapshotCash(last.cash);
      controls.append(info);
    }
    if (preview && !busy) {
      const cloud = vkProgress(preview.json);
      const here = vkProgress(original);
      if (cloud.seed === here.seed && here.time >= cloud.time) {
        const keep = document.createElement('button');
        keep.className = 'secondary';
        keep.textContent = 'Заменить облачную копию местной';
        keep.onclick = () => void act(true);
        controls.append(keep);
      }
      const cancel = document.createElement('button');
      cancel.className = 'link';
      cancel.textContent = 'Отмена';
      cancel.onclick = () => { preview = undefined; message = ''; refresh(); };
      controls.append(cancel);
    }
    if (IS_VK_QA) appendVkDiagnostics(box);
  };

  async function act(keepLocal = false) {
    if (busy || cloudIntegrityBlocked(SAVE_KEY)) return;
    const conflict = vkStatus() === 'conflict';
    if (!vkRetryNote() && !conflict && Date.now() < nextSave) return;
    busy = true;
    message = conflict ? 'Проверяем копию…' : 'Сохраняем и проверяем запись…';
    refresh();
    try {
      if (conflict) {
        const copy = await timed(readVkConflict());
        const time = checkSnapshot(copy);
        if (preview && original === JSON.stringify(city.serialize()) && preview.at === copy.at && preview.day === copy.day && preview.json === copy.json) {
          if (keepLocal) {
            const ok = await timed(keepVkLocal(copy, original));
            preview = undefined;
            message = ok ? 'Запись проверена.' : 'Облако изменилось. Сравни копии ещё раз.';
            return;
          }
          installSnapshot(copy, JSON.stringify(city.serialize()));
          location.reload();
          return;
        }
        original = JSON.stringify(city.serialize());
        preview = copy;
        const warning = vkProgress(original).runId !== vkProgress(copy.json).runId
          ? 'Это могут быть разные партии. Сравни обе копии. ' : '';
        message = warning + 'В облаке день ' + copy.day + ', ' + time + '. Здесь день ' + city.main.today +
          ', ' + formatClock(city.main.time) + ' · ' + snapshotCash(city.main.cash) + '. Загрузка заменит местную игру. Сначала сохраним её резервную копию на устройстве.';
      } else {
        const json = JSON.stringify(city.serialize());
        if (!guardLocalWrite(SAVE_KEY)) return;
        try { localStorage.setItem(SAVE_KEY, json); rememberLocalValue(SAVE_KEY, json); } catch { /* облако доступно и без localStorage */ }
        const day = city.main.today;
        const time = formatClock(city.main.time) + ' · ' + snapshotCash(city.main.cash);
        const save = vkRetryNote() ? retryVkSnapshot : uploadVkSnapshot;
        if (await timed(save(json, day))) {
          message = 'Запись проверена · день ' + day + ', ' + time;
          nextSave = Date.now() + 15000;
          setTimeout(refresh, 15050);
        } else message = '';
      }
    } catch (error) {
      preview = undefined;
      if (error instanceof VkResetAwaitingSave) {
        message = 'После сброса в облаке пока нет новой игры. Сохрани её на устройстве, где начал заново, и проверь копию ещё раз.';
        return;
      }
      if (IS_VK_QA) recordVkFailure(conflict ? 'compare' : 'manual', error);
      message = conflict ? 'Копию загрузить не удалось. Игра остаётся на этом устройстве.' : 'Запись не подтверждена. Проверь связь и статус облака.';
    } finally {
      busy = false;
      refresh();
    }
  }
  window.addEventListener('vk-cloud-change', () => {
    message = '';
    if (!busy) preview = undefined;
    if (vkStatus() === 'conflict') {
      open();
      document.querySelector('.main-menu .vk-sync')?.scrollIntoView({ block: 'nearest' });
    }
    refresh();
  });
  return refresh;
}
