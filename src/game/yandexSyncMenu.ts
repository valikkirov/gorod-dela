import type { City } from '../sim/city';
import { L, tr } from '../sim/i18n';
import { formatClock } from '../sim/clock';
import { formatMoney } from '../sim/economy';
import { yandexSync } from './platform';
import { saveGame } from './save';
import { vkProgress } from './vkProgress';
import { decompressFromBase64 } from 'lz-string';
import type { YaSnapshot } from './yandexSave';

export function yandexSyncMenu(city: City, open: () => void) {
  let busy = false, message = '';
  let preview: YaSnapshot | undefined;
  let original = '';
  const refresh = () => {
    const box = document.querySelector<HTMLElement>('.main-menu .vk-sync');
    if (!box) return;
    const sync = yandexSync();
    const status = sync?.status ?? 'unavailable';
    const conflict = status === 'conflict';
    box.toggleAttribute('data-conflict', conflict);
    const header = document.createElement('strong');
    header.textContent = L('Облако Яндекс Игр');
    const note = document.createElement('span');
    note.textContent = message || ({
      unavailable: L('Облако недоступно. Проверь связь и открой игру заново.'),
      ready: L('Есть изменения. Перед сменой устройства дождись подтверждения.'),
      writing: L('Записываем в облако…'),
      saved: L('Копия подтверждена SDK. Перед сменой устройства сохрани игру.'),
      failed: L('Запись не подтверждена. Повтори сохранение, когда появится связь.'),
      conflict: L('Копии различаются. Запись остановлена. Сравни сохранения перед заменой.'),
    })[status];
    const button = document.createElement('button');
    button.className = 'secondary';
    button.disabled = busy || status === 'unavailable' || status === 'writing';
    button.textContent = conflict
      ? preview ? L('Загрузить облачную копию') : L('Сравнить копии')
      : L('Сохранить в облако');
    button.onclick = () => void act();
    box.replaceChildren(header, note, button);
    if (preview && !busy) {
      const cancel = document.createElement('button');
      cancel.className = 'link';
      cancel.textContent = L('Отмена');
      cancel.onclick = () => { preview = undefined; message = ''; refresh(); };
      box.append(cancel);
    }
  };
  async function act() {
    const sync = yandexSync();
    if (!sync || busy) return;
    busy = true;
    message = '';
    refresh();
    try {
      if (sync.status === 'conflict') {
        const json = JSON.stringify(city.serialize());
        if (preview && original === json && await sync.installCloud(preview, json)) {
          window.dispatchEvent(new Event('gorod-dela:reset'));
          location.reload();
          return;
        }
        preview = await sync.read();
        original = json;
        const here = vkProgress(json);
        const remote = preview.save ? vkProgress(decompressFromBase64(preview.save)) : null;
        const describe = (p: typeof here) => tr`день ${p.day}, ${formatClock(p.time)} · ${formatMoney(p.cash)}`;
        message = L('На устройстве:') + ' ' + describe(here) + '. ' + L('В облаке:') + ' ' +
          (remote ? describe(remote) : L('Нет сохранённого города')) + '. ' +
          L('Загрузка заменит местную игру; текущая копия останется в резерве на устройстве.');
      } else {
        saveGame(city, undefined, true);
        const ok = await sync.record(JSON.stringify(city.serialize()), true);
        message = yandexSync()?.status === 'conflict' ? '' : ok ? L('Копия подтверждена SDK.') : L('Запись ещё не подтверждена. Проверь статус через несколько секунд.');
      }
    } catch {
      preview = undefined;
      message = L('Не удалось подтвердить операцию. Местная игра сохранена, если доступно хранилище.');
    } finally { busy = false; refresh(); }
  }
  window.addEventListener('ya-cloud-change', () => {
    if (!busy) message = '';
    if (yandexSync()?.status === 'conflict') open();
    refresh();
  });
  return refresh;
}
