// Главное меню: при запуске на площадках (ВКонтакте требует стартовое меню, правило 4.2.10) и в любой момент —
// кнопкой ☰ над картой. Продолжить, обучение, звук, язык, размер интерфейса, эффекты погоды, друзья, новая игра.
// Пока меню открыто, игра стоит.
import { L, tr } from '../sim/i18n';
import { getLang } from '../sim/i18n';
import { switchLang } from './lang';
import { canInviteFriends, cloudSaveStatus, inviteFriends, PLATFORM } from './platform';
import { sendInvite } from './invite';
import { isTemporaryGame } from './save';
import { applyUiScale, settings, UI_SCALES, type UiScale } from './settings';
import { BUS_LABEL, sound, type Bus } from './sound';

const NB = ' ';

export interface MenuHooks {
  /** Есть сохранённая игра (подпись «Продолжить» вместо «Играть») */
  started: () => boolean;
  /** Поставить на паузу и вернуть прежнюю скорость */
  pause: () => () => void;
  /** Пройти обучение заново */
  replayTutorial: () => void;
  /** Игровые плашки и ссылки панели: аккаунт, друзья, испытание, Boosty, перенос, «как играть», начать заново */
  extra: () => string;
  /** Нажатие на них (data-action) — их обрабатывает панель */
  action: (ev: Event) => void | Promise<void>;
  /** Поле ввода в них (файл сохранения) */
  change: (ev: Event) => Promise<void>;
}

let root: HTMLDivElement | null = null;
let resume: (() => void) | null = null;
let hooks: MenuHooks;

const onOff = (what: string, on: boolean) =>
  `<button class="chip${on ? ' on' : ''}" data-menu="${what}" data-value="on">${L('Вкл.')}</button><button class="chip${on ? '' : ' on'}" data-menu="${what}" data-value="off">${L('Выкл.')}</button>`;

const scaleLabel = (v: UiScale) => (v === 'auto' ? L('Авто') : `${Math.round(v * 100)}${NB}%`);

function render(): void {
  if (!root) return;
  const previous = root.querySelector<HTMLElement>('.main-menu');
  const hadFocus = previous?.contains(document.activeElement);
  const scrollTop = previous?.scrollTop ?? 0;
  const started = hooks.started();
  const soundRows = (Object.keys(BUS_LABEL) as Bus[])
    .map((bus) => {
      const v = Math.round(sound.mix[bus] * 100);
      return `<label class="sound-row ${sound.enabled ? '' : 'off'}"><span>${BUS_LABEL[bus]}</span>
        <input type="range" min="0" max="100" step="5" value="${v}" data-bus="${bus}" ${sound.enabled ? '' : 'disabled'} aria-label="${BUS_LABEL[bus]}" />
        <small data-level="${bus}">${v ? `${v}${NB}%` : L('выкл.')}</small></label>`;
    })
    .join('');
  const scales = UI_SCALES.map(
    (v) => `<button class="chip${settings.ui === v ? ' on' : ''}" data-menu="ui" data-value="${v}">${scaleLabel(v)}</button>`,
  ).join('');
  // Во ВКонтакте игра только на русском
  const lang =
    PLATFORM === 'vk'
      ? ''
      : tr`<div class="menu-row"><span class="grow">Язык</span><button class="chip${getLang() === 'ru' ? ' on' : ''}" data-menu="lang" data-value="ru">Русский</button><button class="chip${getLang() === 'en' ? ' on' : ''}" data-menu="lang" data-value="en">English</button></div>`;
  root.innerHTML = tr`<div class="main-menu" role="dialog" aria-label="Главное меню">
    <h2>Город дела</h2>
    <small class="tagline">Маленькое дело. Живая улица.</small>
    <button class="primary big" data-menu="play">${started ? L('Продолжить') : L('Играть')}</button>
    <button class="secondary" data-menu="tutorial">Обучение с\u00a0начала</button>
    ${canInviteFriends() ? tr`<button class="secondary" data-menu="friends">👋 Позвать друзей</button>` : ''}
    <div class="menu-game">${hooks.extra()}</div>
    <h4>Звук</h4>
    <div class="chips">${onOff('sound', sound.enabled)}</div>
    ${soundRows}
    <h4>Экран</h4>
    ${lang}
    <small>Размер кнопок и\u00a0текста</small>
    <div class="chips">${scales}</div>
    <small>Дождь, снег и\u00a0облака над картой</small>
    <div class="chips">${onOff('fx', settings.weatherFx)}</div>
    ${PLATFORM === 'vk' && cloudSaveStatus() === 'ready' && !isTemporaryGame() ? tr`<small>Игра сохраняется и\u00a0в\u00a0облако ВКонтакте: продолжишь с\u00a0телефона или компьютера.</small>` : ''}
  </div>`;
  const dialog = root.querySelector<HTMLElement>('.main-menu')!;
  dialog.setAttribute('aria-modal', 'true');
  dialog.tabIndex = -1;
  dialog.scrollTop = scrollTop;
  if (hadFocus) dialog.focus({ preventScroll: true });
}

function close(): void {
  if (!root) return;
  root.remove();
  root = null;
  resume?.();
  resume = null;
}

export function openMenu(): void {
  if (root) return;
  const app = document.getElementById('app')!;
  const focused = document.activeElement;
  const wasInert = app.inert;
  const unpause = hooks.pause();
  app.inert = true;
  resume = () => {
    app.inert = wasInert;
    if (focused instanceof HTMLElement) focused.focus({ preventScroll: true });
    unpause();
  };
  root = document.createElement('div');
  root.className = 'overlay menu-overlay';
  document.body.append(root);
  render();
  root.querySelector<HTMLElement>('.main-menu')!.focus({ preventScroll: true });
  root.addEventListener('click', async (ev) => {
    // Плашки и ссылки панели: их действие делает панель; окна (обучение, идея, испытание) — после закрытия меню
    const act = (ev.target as HTMLElement).closest<HTMLButtonElement>('button[data-action]');
    if (act) {
      const leave = ['tutorial', 'feedback', 'invite-open', 'challenge', 'normal-game', 'challenge-result', 'account-login'].includes(act.dataset.action ?? '');
      if (leave) close();
      const completion = hooks.action(ev);
      if (!leave) render();
      if (completion) {
        await completion;
        if (!leave) render();
      }
      return;
    }
    const el = (ev.target as HTMLElement).closest<HTMLElement>('[data-menu]');
    if (!el) {
      // Нажали мимо меню — продолжить
      if (ev.target === root) close();
      return;
    }
    const what = el.dataset.menu;
    if (what === 'play') close();
    else if (what === 'tutorial') {
      close();
      hooks.replayTutorial();
    } else if (what === 'friends') {
      if (canInviteFriends()) void inviteFriends();
      else void sendInvite();
    } else if (what === 'lang') {
      if (el.dataset.value !== getLang()) switchLang();
    } else if (what === 'ui') {
      const v = el.dataset.value!;
      settings.setUi(v === 'auto' ? 'auto' : (Number(v) as UiScale));
      render();
    } else if (what === 'sound') {
      if ((el.dataset.value === 'on') !== sound.enabled) sound.toggle();
      render();
    } else if (what === 'fx') {
      settings.setWeatherFx(el.dataset.value === 'on');
      render();
    }
  });
  // Файл сохранения (перенос на другое устройство) выбирают в поле ввода — его обработчик у панели
  root.addEventListener('change', async (ev) => {
    await hooks.change(ev);
    render();
  });
  root.addEventListener('input', (ev) => {
    const el = ev.target as HTMLInputElement;
    const bus = el.dataset.bus as Bus | undefined;
    if (!bus) return;
    sound.setLevel(bus, Number(el.value) / 100);
    const label = root?.querySelector(`[data-level="${bus}"]`);
    if (label) label.textContent = Number(el.value) ? `${el.value}${NB}%` : L('выкл.');
  });
}

/** Подключить меню: кнопка ☰ над картой; на площадках — открыть при запуске */
export function initMenu(h: MenuHooks, openNow: boolean): void {
  hooks = h;
  applyUiScale();
  // Кнопка меню: на компьютере — в шапке, на телефоне — над кнопкой звука
  for (const id of ['menu-btn', 'menu-top', 'save-notice-menu']) {
    document.getElementById(id)?.addEventListener('click', (ev) => {
      ev.stopPropagation();
      openMenu();
    });
  }
  if (openNow) openMenu();
}

/** Меню открыто (обучение ждёт, пока его закроют) */
export const menuOpen = (): boolean => root !== null;

export function onMenuClosed(cb: () => void): void {
  if (!root) return cb();
  const t = setInterval(() => {
    if (!root) {
      clearInterval(t);
      cb();
    }
  }, 200);
}
