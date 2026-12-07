// Главное меню: при запуске на площадках (ВКонтакте требует стартовое меню, правило 4.2.10) и в любой момент —
// кнопкой ☰ над картой. Продолжить, обучение, звук, язык, размер интерфейса, эффекты погоды, друзья, новая игра.
// Пока меню открыто, игра стоит.
import { L, tr } from '../sim/i18n';
import { getLang } from '../sim/i18n';
import { switchLang } from './lang';
import { canInviteFriends, inviteFriends, PLATFORM } from './platform';
import { sendInvite } from './invite';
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
  /** Начать новую игру (стирает сохранение) */
  restart: () => void;
}

let root: HTMLDivElement | null = null;
let resume: (() => void) | null = null;
let askRestart = false;
let hooks: MenuHooks;

const onOff = (what: string, on: boolean) =>
  `<button class="chip${on ? ' on' : ''}" data-menu="${what}" data-value="on">${L('Вкл.')}</button><button class="chip${on ? '' : ' on'}" data-menu="${what}" data-value="off">${L('Выкл.')}</button>`;

const scaleLabel = (v: UiScale) => (v === 'auto' ? L('Авто') : `${Math.round(v * 100)}${NB}%`);

function render(): void {
  if (!root) return;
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
    <button class="secondary" data-menu="tutorial">Обучение с начала</button>
    <button class="secondary" data-menu="friends">👋 Позвать друзей</button>
    <h4>Звук</h4>
    <div class="chips">${onOff('sound', sound.enabled)}</div>
    ${soundRows}
    <h4>Экран</h4>
    ${lang}
    <small>Размер кнопок и\u00a0текста</small>
    <div class="chips">${scales}</div>
    <small>Дождь, снег и\u00a0облака над картой</small>
    <div class="chips">${onOff('fx', settings.weatherFx)}</div>
    <h4>Игра</h4>
    <small>Игра сохраняется сама${PLATFORM === 'vk' ? L(' и в облако ВКонтакте: продолжишь с телефона или компьютера') : ''}.</small>
    ${
      askRestart
        ? tr`<div class="menu-row"><small class="grow">Начать заново? Город, деньги и точки пропадут.</small><button class="small" data-menu="restart-yes">Да, заново</button><button class="small secondary" data-menu="restart-no">Отмена</button></div>`
        : started
          ? tr`<button class="link" data-menu="restart">Начать новую игру</button>`
          : ''
    }
  </div>`;
}

function close(): void {
  if (!root) return;
  root.remove();
  root = null;
  askRestart = false;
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
    } else if (what === 'restart') {
      askRestart = true;
      render();
    } else if (what === 'restart-no') {
      askRestart = false;
      render();
    } else if (what === 'restart-yes') hooks.restart();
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
  const btn = document.getElementById('menu-btn');
  btn?.addEventListener('click', (ev) => {
    ev.stopPropagation();
    openMenu();
  });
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
