import { L } from '../sim/i18n';
import { LANGUAGE_CHANGE } from './lang';

/** Переносим те же кнопки с обработчиками. Шапка меняет высоту при переносах,
 * повороте и смене масштаба, поэтому размер листа считаем от её нижней границы. */
export function initMobileControls(): void {
  const app = document.getElementById('app')!;
  const bar = document.getElementById('topbar')!;
  const map = document.getElementById('game')!;
  const tools = document.getElementById('zoom')!;
  const sound = document.getElementById('sound-panel')!;
  const mobile = matchMedia('(max-width: 899px)');
  const menu = document.getElementById('menu-btn')!;
  const speeds = document.getElementById('speeds')!;
  const row = document.getElementById('mobile-actions') ?? document.createElement('div');
  row.id = 'mobile-actions';
  const toggle = document.createElement('button');
  toggle.id = 'map-tools';
  toggle.type = 'button';
  toggle.setAttribute('aria-controls', tools.id);
  toggle.title = L('Карта и звук');
  toggle.setAttribute('aria-label', toggle.title);
  window.addEventListener(LANGUAGE_CHANGE, () => { toggle.title = L('Карта и звук'); toggle.setAttribute('aria-label', toggle.title); });
  toggle.innerHTML = '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M3 7h4m4 0h10M3 17h10m4 0h4"/><circle cx="9" cy="7" r="2.5"/><circle cx="15" cy="17" r="2.5"/></svg>';
  const expand = (open: boolean) => {
    tools.hidden = mobile.matches && !open;
    toggle.setAttribute('aria-expanded', String(open));
    if (!open) sound.hidden = true;
  };
  toggle.addEventListener('click', () => expand(!!tools.hidden));
  document.addEventListener('keydown', (event) => {
    if (mobile.matches && event.key === 'Escape' && !tools.hidden) {
      expand(false);
      toggle.focus();
    }
  });
  menu.addEventListener('click', () => expand(false));
  const measure = () => {
    const top = Math.ceil(bar.getBoundingClientRect().bottom - app.getBoundingClientRect().top + 4);
    app.style.setProperty('--bar-end', top + 'px');
  };
  const move = () => {
    if (mobile.matches) {
      if (menu.parentElement === row) {
        // Keep an in-flight Web touch attached to the original element.
        menu.after(toggle);
      } else {
        row.append(menu, toggle, speeds);
        bar.append(row);
      }
      bar.append(tools);
    } else {
      tools.prepend(menu);
      bar.insertBefore(speeds, document.getElementById('cash'));
      row.remove();
      map.append(tools);
    }
    expand(false);
    (mobile.matches ? app : map).append(sound);
    measure();
  };
  mobile.addEventListener('change', move);
  new ResizeObserver(measure).observe(bar);
  move();
}
