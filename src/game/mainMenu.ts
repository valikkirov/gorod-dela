// Главное меню: при запуске на площадках (ВКонтакте требует стартовое меню, правило 4.2.10) и в любой момент —
// кнопкой ☰ над картой. Продолжить, обучение, звук, язык, размер интерфейса, эффекты погоды, друзья, новая игра.
// Пока меню открыто, игра стоит.
import { L, tr } from '../sim/i18n';
import { getLang } from '../sim/i18n';
import { LANGUAGE_CHANGE, switchLang } from './lang';
import { canInviteFriends, inviteFriends, PLATFORM } from './platform';
import { sendInvite } from './invite';
import { applyUiScale, settings, UI_SCALES, type UiScale } from './settings';
import { BUS_LABEL, sound, type Bus } from './sound';

const NB = ' ';

export interface MenuHooks {
  sync?: () => void;
  /** Есть сохранённая игра (подпись «Продолжить» вместо «Играть») */
  started: () => boolean;
  /** Поставить на паузу и вернуть прежнюю скорость */
  pause: () => () => void;
  /** Пройти обучение заново */
  replayTutorial: () => void;
  /** Игровые плашки и ссылки панели: аккаунт, друзья, испытание, Boosty, перенос, «как играть», начать заново */
  extra: () => string;
  /** Нажатие на них (data-action) — их обрабатывает панель */
  action: (ev: Event) => void;
  /** Поле ввода в них (файл сохранения) */
  change: (ev: Event) => void;
}

let root: HTMLDivElement | null = null;
let resume: (() => void) | null = null;
let hooks: MenuHooks;

const onOff = (what: string, on: boolean) =>
  `<button class="chip${on ? ' on' : ''}" data-menu="${what}" data-value="on">${L('Вкл.')}</button><button class="chip${on ? '' : ' on'}" data-menu="${what}" data-value="off">${L('Выкл.')}</button>`;

const scaleLabel = (v: UiScale) => (v === 'auto' ? L('Авто') : `${Math.round(v * 100)}${NB}%`);

function render(): void {
  if (!root) return;
  const extrasOpen = !!root.querySelector('.menu-extras[open]');
  const soundOpen = root.querySelector('.menu-sound[open]');
  const screenOpen = root.querySelector('.menu-screen[open]');
  const scroll = root.querySelector('.main-menu')?.scrollTop ?? 0;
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
  root.innerHTML = `<div class="main-menu" role="dialog" aria-label="${L('Главное меню')}">
    <h2>${L('Город дела')}</h2>
    <small class="tagline">${L('Маленькое дело. Живая улица.')}</small>
    <button class="primary big" data-menu="play">${started ? L('Продолжить') : L('Играть')}</button>
    <button class="secondary" data-menu="tutorial">${L('Обучение с\u00a0начала')}</button>
    ${canInviteFriends() ? tr`<button class="secondary" data-menu="friends">👋 Позвать друзей</button>` : ''}
    <div class="menu-game">${hooks.extra()}</div>
    <details class="menu-sound"><summary>${L('Звук')}</summary>
    <div class="chips">${onOff('sound', sound.enabled)}</div>
    ${soundRows}
    </details>
    <details class="menu-screen"><summary>${L('Экран')}</summary>
    ${lang}
    <small>${L('Размер кнопок и\u00a0текста')}</small>
    <div class="chips">${scales}</div>
    <small>${L('Дождь, снег и\u00a0облака над картой')}</small>
    <div class="chips">${onOff('fx', settings.weatherFx)}</div>
    </details>
    ${PLATFORM === 'vk' && !hooks.sync ? tr`<small>Игра сохраняется и\u00a0в\u00a0облако ВКонтакте: продолжишь с\u00a0телефона или компьютера.</small>` : ''}
  </div>`;
  root.querySelector('[data-menu="fx"]')?.parentElement?.insertAdjacentHTML('afterend',
    `<small>${L('Реплики героев в обзоре')}</small><div class="chips">${onOff('neighbors', settings.neighborNotes)}</div>`);
  if (started) root.querySelector<HTMLElement>('[data-menu="tutorial"]')!.textContent = L('Повторить подсказки');
  if (hooks.sync) {
    const box = document.createElement('section');
    box.className = 'vk-sync';
    box.setAttribute('aria-live', 'polite');
    root.querySelector('.menu-game')?.before(box);
    hooks.sync();
  }
  const tiles = root.querySelectorAll('.menu-game .foot-tile');
  if (tiles.length) {
    const extras = document.createElement('details');
    extras.className = 'menu-extras';
    extras.open = extrasOpen;
    const heading = document.createElement('summary');
    heading.textContent = tiles.length === 1 ? L('Друзья') : L('Друзья, испытания и поддержка');
    extras.append(heading, ...tiles);
    root.querySelector('.main-menu')!.append(extras);
  }
  if (screenOpen) root.querySelector('.menu-screen')?.setAttribute('open', '');
  if (soundOpen) root.querySelector('.menu-sound')?.setAttribute('open', '');
  root.querySelector('.main-menu')!.scrollTop = scroll;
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
  resume = hooks.pause();
  root = document.createElement('div');
  root.className = 'overlay menu-overlay';
  document.body.append(root);
  render();
  root.addEventListener('click', (ev) => {
    // Плашки и ссылки панели: их действие делает панель; окна (обучение, идея, испытание) — после закрытия меню
    const act = (ev.target as HTMLElement).closest<HTMLElement>('[data-action]');
    if (act) {
      const leave = ['tutorial', 'feedback', 'challenge', 'normal-game', 'challenge-result', 'account-login'].includes(act.dataset.action ?? '');
      if (leave) close();
      hooks.action(ev);
      if (!leave) {
        render();
        setTimeout(render, 600);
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
    } else if (what === 'neighbors') {
      settings.setNeighborNotes(el.dataset.value === 'on');
      render();
    } else if (what === 'fx') {
      settings.setWeatherFx(el.dataset.value === 'on');
      render();
    }
  });
  // Файл сохранения (перенос на другое устройство) выбирают в поле ввода — его обработчик у панели
  root.addEventListener('change', (ev) => {
    hooks.change(ev);
    setTimeout(render, 600);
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
  const updateLabels = () => {
    const mainLabel = L('Главное меню');
    document.getElementById('menu-btn')!.textContent = mainLabel;
    document.getElementById('menu-top')!.textContent = '☰ ' + mainLabel;
    for (const id of ['menu-btn', 'menu-top']) {
      document.getElementById(id)?.setAttribute('aria-label', mainLabel);
      document.getElementById(id)?.setAttribute('title', mainLabel);
    }
  };
  updateLabels();
  window.addEventListener(LANGUAGE_CHANGE, () => { updateLabels(); render(); });
  // Кнопка меню: на компьютере — в шапке, на телефоне — в строке управления
  for (const id of ['menu-btn', 'menu-top']) {
    document.getElementById(id)?.addEventListener('click', (ev) => {
      ev.stopPropagation();
      openMenu();
    });
  }
  document.dispatchEvent(new Event('menu-ready'));
  const pending = document.documentElement.dataset.pendingMenu === '1';
  delete document.documentElement.dataset.pendingMenu;
  if (openNow || pending) openMenu();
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
