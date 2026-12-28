import { openBackups } from './saveRecovery';
import type { City } from '../sim/city';
import { L, tr, historicalText } from '../sim/i18n';
import { formatClock } from '../sim/clock';
import { formatMoney } from '../sim/economy';
import { yandexSync } from './platform';
import { saveSlot } from './saveSlot';
import { KEY, saveGame } from './save';
import { vkProgress } from './vkProgress';
import { decompressFromBase64 } from 'lz-string';
import type { YaSnapshot } from './yandexSave';

export function yandexSyncMenu(city: City, open: () => void) {
  let busy = false, message = '';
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
    note.textContent = (message ? historicalText(message) : '') || ({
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
      ? L('Сравнить копии')
      : L('Сохранить в облако');
    button.onclick = () => void act();
    const slot = saveSlot(KEY);
    const local = slot.writing ? L('Сохранение на устройстве…')
      : slot.baseline ? L('На устройстве есть сохранение.') : L('На устройстве пока нет сохранения.');
    note.textContent = local + ' ' + note.textContent;
    const copies = document.createElement('button');
    copies.className = 'secondary';
    copies.dataset.backups = '';
    copies.textContent = L('Резервные копии');
    copies.disabled = busy || slot.writing;
    copies.onclick = () => void slot.run(async () => {
      if (!document.querySelector('.main-menu') || document.querySelector('dialog[open]')) return false;
      openBackups(KEY,() => JSON.stringify(city.serialize()));
      return true;
    });
    box.replaceChildren(header, note, button, copies);
  };
  type Direction = 'upload' | 'download';
  function compare(remote: YaSnapshot, original: string, local: string | null) {
    const dialog = document.createElement('dialog');
    dialog.className = 'ya-compare';
    dialog.setAttribute('aria-label', L('Сравнить копии'));
    const heading = document.createElement('strong');
    heading.textContent = L('Сравнить копии');
    dialog.append(heading);
    function card(label: string, json: string | null, date?: number) {
      const section = document.createElement('section');
      const title = document.createElement('b');
      title.textContent = label;
      section.append(title);
      if (json) {
        const p = vkProgress(json);
        section.append(document.createElement('br'), tr`день ${p.day}, ${formatClock(p.time)} · ${formatMoney(p.cash)}`);
      } else section.append(document.createElement('br'), L('Нет сохранённого города'));
      if (date && Number.isFinite(new Date(date).getTime())) {
        const stamp = document.createElement('small');
        stamp.textContent = L('Сохранено') + ' · ' + new Date(date).toLocaleString(document.documentElement.lang);
        section.append(stamp);
      }
      dialog.append(section);
    }
    card(L('На устройстве:'), original, yandexSync()?.localDate(original));
    card(L('В облаке:'), remote.save ? decompressFromBase64(remote.save) : null, remote.savedAt);
    const actions = document.createElement('div');
    dialog.append(actions);
    function button(id: string, label: string, click: () => void) {
      const el = document.createElement('button');
      el.dataset.ya = id;
      el.className = id === 'confirm' ? 'primary' : 'secondary';
      el.textContent = label;
      el.onclick = click;
      actions.append(el);
      return el;
    }
    const cancel = () => button('cancel', L('Отмена'), () => dialog.close());
    function confirm(direction: Direction) {
      heading.textContent = direction === 'upload'
        ? L('Заменить облачную копию данными устройства?')
        : L('Заменить игру на устройстве облачной копией?');
      actions.replaceChildren();
      actions.append(L('Резервная копия останется на этом устройстве.'));
      button('confirm', L('Подтвердить замену'), () => {
        dialog.close();
        void act({ direction, original, remote, local });
      });
      cancel().focus();
    }
    button('upload', L('Сохранить копию с устройства в облако'), () => confirm('upload'));
    button('download', L('Загрузить облачную копию'), () => confirm('download')).disabled = !remote.save;
    cancel();
    dialog.onclose = () => dialog.remove();
    document.body.append(dialog);
    dialog.showModal();
  }
  async function act(choice?: { direction: Direction; original: string; remote: YaSnapshot; local: string | null }) {
    const sync = yandexSync();
    if (!sync || busy) return;
    busy = true;
    // Hide the preceding acknowledgement synchronously, before waiting for
    // Web Locks or IndexedDB. Only the result for this request may confirm it.
    message = !choice && sync.status !== 'conflict' ? L('Записываем в облако…') : '';
    refresh();
    try {
      if (choice) {
        const { direction, original, remote } = choice;
        const slot = saveSlot(KEY);
        const ok = await slot.run(async () => {
          const before = slot.baseline;
          const done = await sync.resolveConflict(direction, remote, original, () => JSON.stringify(city.serialize()) === original, choice.local);
          if (direction === 'download') {
            // Cleanup may fail after the new city has already replaced this session.
            if (!done && slot.baseline !== before) throw Error('Incomplete cloud install');
            if (done) slot.stop();
          }
          return done;
        });
        if (!ok) {
          message = sync.status === 'unavailable' ? '' : L('Замена не подтверждена. Сравни копии ещё раз.');
        } else if (direction === 'download') {
          window.dispatchEvent(new Event('gorod-dela:reset'));
          location.reload();
        }
      } else if (sync.status === 'conflict') {
        compare(await sync.read(), JSON.stringify(city.serialize()), sync.localSnapshot());
      } else {
        const ok = await saveGame(city, KEY, true);
        message = yandexSync()?.status === 'conflict' ? '' : ok ? L('Копия подтверждена SDK.') : L('Запись ещё не подтверждена. Проверь статус через несколько секунд.');
      }
    } catch {
      message = L('Не удалось подтвердить операцию. Местная игра сохранена, если доступно хранилище.');
    } finally { busy = false; refresh(); }
  }
  window.addEventListener('ya-local-change', refresh);
  window.addEventListener('ya-cloud-change', () => {
    if (!busy) message = '';
    if (yandexSync()?.status === 'conflict') open();
    refresh();
  });
  return refresh;
}
