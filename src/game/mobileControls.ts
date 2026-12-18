/** Переносим те же кнопки с обработчиками. Шапка меняет высоту при переносах,
 * повороте и смене масштаба, поэтому размер листа считаем от её нижней границы. */
export function initMobileControls(): void {
  const app = document.getElementById('app')!;
  const bar = document.getElementById('topbar')!;
  const map = document.getElementById('game')!;
  const tools = document.getElementById('zoom')!;
  const sound = document.getElementById('sound-panel')!;
  const mobile = matchMedia('(max-width: 899px)');
  const measure = () => {
    const top = Math.ceil(bar.getBoundingClientRect().bottom - app.getBoundingClientRect().top + 4);
    app.style.setProperty('--bar-end', top + 'px');
  };
  const move = () => {
    (mobile.matches ? bar : map).append(tools);
    (mobile.matches ? app : map).append(sound);
    measure();
  };
  mobile.addEventListener('change', move);
  new ResizeObserver(measure).observe(bar);
  move();
}
