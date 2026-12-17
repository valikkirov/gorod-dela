import { formatMoney } from '../sim/economy';
import { City } from '../sim/city';
import { dayNumber, formatClock } from '../sim/clock';
import { VK_CONFLICT_KEY, readVkConflict, uploadVkSnapshot, vkStatus } from './platform';
import { SAVE_KEY, STORAGE_NS } from './vkQa';
import { canWriteVkCloud } from './vkCloudSafety';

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
  if (vkStatus() !== 'conflict') throw new Error('Not in conflict');
  checkSnapshot(snapshot);
  const backup = SAVE_KEY + ':before-vk-load';
  localStorage.setItem(backup, current);
  if (localStorage.getItem(backup) !== current) throw new Error('Local backup failed');
  localStorage.setItem(STORAGE_NS + ':savedAt', String(snapshot.at));
  localStorage.setItem(STORAGE_NS + ':savedDay', String(snapshot.day));
  localStorage.setItem(SAVE_KEY, snapshot.json);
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
    const button = document.createElement('button');
    button.className = 'secondary';
    button.disabled = busy || (!conflict && (!canWriteVkCloud(vkStatus()) || Date.now() < nextSave));
    button.textContent = conflict ? preview ? 'Загрузить и перезапустить' : 'Проверить облачную копию' : 'Сохранить в облако';
    button.onclick = () => void act();
    box.replaceChildren(label, note, button);
    if (preview && !busy) {
      const cancel = document.createElement('button');
      cancel.className = 'link';
      cancel.textContent = 'Отмена';
      cancel.onclick = () => { preview = undefined; message = ''; refresh(); };
      box.append(cancel);
    }
  };

  async function act() {
    if (busy) return;
    const conflict = vkStatus() === 'conflict';
    if (!conflict && Date.now() < nextSave) return;
    busy = true;
    message = conflict ? 'Проверяем копию…' : 'Сохраняем и проверяем запись…';
    refresh();
    try {
      if (conflict) {
        const copy = await timed(readVkConflict());
        const time = checkSnapshot(copy);
        if (preview && original === JSON.stringify(city.serialize()) && preview.at === copy.at && preview.day === copy.day && preview.json === copy.json) {
          installSnapshot(copy, JSON.stringify(city.serialize()));
          location.reload();
          return;
        }
        original = JSON.stringify(city.serialize());
        preview = copy;
        message = 'В облаке день ' + copy.day + ', ' + time + '. Здесь день ' + city.main.today +
          ', ' + formatClock(city.main.time) + ' · ' + snapshotCash(city.main.cash) + '. Загрузка заменит местную игру. Сначала сохраним её резервную копию на устройстве.';
      } else {
        const json = JSON.stringify(city.serialize());
        try { localStorage.setItem(SAVE_KEY, json); } catch { /* облако доступно и без localStorage */ }
        const day = city.main.today;
        const time = formatClock(city.main.time) + ' · ' + snapshotCash(city.main.cash);
        if (await timed(uploadVkSnapshot(json, day))) {
          message = 'Запись проверена · день ' + day + ', ' + time;
          nextSave = Date.now() + 15000;
          setTimeout(refresh, 15050);
        } else message = '';
      }
    } catch {
      preview = undefined;
      message = conflict ? 'Копию загрузить не удалось. Игра остаётся на этом устройстве.' : 'Запись не подтверждена. Проверь связь и статус облака.';
    } finally {
      busy = false;
      refresh();
    }
  }
  window.addEventListener('vk-cloud-change', () => {
    message = '';
    if (vkStatus() === 'conflict') {
      open();
      document.querySelector('.main-menu .vk-sync')?.scrollIntoView({ block: 'nearest' });
    }
    refresh();
  });
  return refresh;
}
