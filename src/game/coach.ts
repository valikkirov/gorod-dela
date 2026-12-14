// Обучение в игре: подсказка показывает, куда нажать, и ждёт, пока игрок сделает это сам.
// Шаги: житель → его карточка → открыть помещение → меню → цена → скорость → первый гость → отчёт дня.
// Пока игрок наблюдает, город движется медленно; чтение и первые решения защищены паузой.
// VK SDK и ручная пауза игрока имеют приоритет над темпом обучения.
// Старые карточки «Как играть» остались справкой — по кнопке внизу панели.
import type { City } from '../sim/city';
import { bindShort } from '../sim/heroes';
import { L, tr } from '../sim/i18n';
import { goal, goalOnce } from './metrika';
import { paceForCoachStep, type CoachPace } from './coachPace';
import { placeCoachBubble } from './coachLayout';
import { firstDayResultText, firstSaleText, type FirstSaleFact } from './coachFirstSale';

const KEY = 'gorod-dela:coach-done';

export function coachDone(): boolean {
  try {
    return localStorage.getItem(KEY) === '1';
  } catch {
    return true;
  }
}

/** Пройти обучение заново (из меню) */
export function resetCoach(): void {
  try {
    localStorage.removeItem(KEY);
  } catch {
    /* приватный режим */
  }
}

function markDone(): void {
  try {
    localStorage.setItem(KEY, '1');
  } catch {
    /* приватный режим — не страшно */
  }
}

/** Что произошло в игре: нажали на жителя, сменили вкладку… */
const listeners = new Set<(name: string) => void>();
export function coachSignal(name: string): void {
  for (const l of listeners) l(name);
}

/** Точное событие покупки — в отличие от общего счётчика гостей. */
export interface CoachSale {
  residentId: number;
  itemId: string;
  price: number;
}
const saleListeners = new Set<(sale: CoachSale) => void>();
export function coachSale(sale: CoachSale): void {
  for (const listener of saleListeners) listener(sale);
}

interface Ctx {
  city: City;
  speed: () => number;
  openDrawer: () => void;
  collapseDrawer: () => void;
  setPace: (pace: CoachPace) => void;
  showReport: () => void;
}

interface Step {
  id: string;
  text: () => string;
  /** Куда показывать; нет цели — подсказка над картой */
  target?: () => HTMLElement | null;
  /** Кнопка в подсказке: шаг закончится по ней */
  ok?: () => string;
  /** Что сделать при входе в шаг */
  enter?: (c: Ctx) => void;
  /** Шаг выполнен (проверяется каждый кадр) */
  done?: (c: Ctx, s: State) => boolean;
  /** Сигнал, завершающий шаг */
  signal?: (name: string) => boolean;
  /** Шаг уже не нужен (игрок сделал это раньше) — пропускаем */
  skip?: (c: Ctx) => boolean;
  /** Без подсказки: просто ждём */
  silent?: boolean;
  /** Через сколько мс шаг закончится сам */
  auto?: number;
}

interface State {
  /** Сколько дней в отчётах было при входе в шаг */
  reports: number;
  saleDay: number;
}

const q = <T extends HTMLElement = HTMLElement>(sel: string): T | null => document.querySelector<T>(sel);
const opened = (c: Ctx): boolean => c.city.main.cafe.opened;

const STEPS: Step[] = [
  {
    id: 'resident',
    text: () => tr`<b>Это твоя улица.</b> Жители живут сами: едут на работу, обедают, гуляют. Нажми на любого человека на карте.`,
    signal: (n) => n === 'resident',
    skip: opened,
  },
  {
    id: 'card',
    text: () => tr`Здесь видно, куда он идёт, чего хочет и сколько готов заплатить. О твоём деле он пока не знает — его ещё нет.`,
    target: () => q('#panel .card-head') ?? q('#panel'),
    ok: () => L('Понятно'),
    skip: opened,
  },
  {
    id: 'open',
    text: () => tr`Выбери помещение. Кафе с залом — гости сидят и заказывают больше. Киоск у метро дешевле, только навынос.`,
    target: () => q('#panel .premises-list') ?? q('#panel [data-action="open-cafe"]'),
    enter: (c) => {
      // Из карточки жителя — обратно к помещениям
      q('#panel [data-action="back"]')?.click();
      c.openDrawer();
    },
    done: opened,
  },
  {
    id: 'menu',
    text: () => tr`Теперь у тебя есть своё заведение! Загляни в меню: что продаёшь и почём.`,
    target: () => q('#panel .subtabs button[data-item="menu"]') ?? q('#panel .tabs button:nth-child(2)'),
    enter: (c) => c.openDrawer(),
    done: () => !!q('#panel .menu-head'),
  },
  {
    id: 'price',
    text: () =>
      q('#panel [data-action="price-up"]')
        ? tr`Поменяй цену: дороже — больше денег с гостя, но часть гостей уйдёт.`
        : tr`Нажми на любую позицию меню.`,
    target: () => q('#panel [data-action="price-up"]') ?? q('#panel [data-action="item-toggle"]'),
    done: (c) => c.city.main.steps.price !== undefined,
  },
  {
    id: 'speed',
    text: () => tr`Время пока на паузе. Переключи скорость на ×2, чтобы город снова ожил и пришли первые гости.`,
    target: () => q('#speeds [data-role="cycle"]'),
    enter: (c) => c.collapseDrawer(),
    done: (c) => c.speed() > 1,
  },
  {
    id: 'guest',
    text: () => tr`Жители зайдут, если знают о тебе, им по карману и идти недалеко. Ждём первых гостей…`,
    done: (c) => c.city.main.guestsServed > 0,
  },
  {
    id: 'first',
    text: () => tr`<b>Первый гость!</b> Чтобы о тебе узнало больше людей, загляни потом во вкладку «Гости → Реклама».`,
    auto: 5500,
    ok: () => L('Дальше'),
  },
  {
    id: 'wait',
    text: () => '',
    silent: true,
    // Не ждём лишний день, если отчёт сформировался во время поздравления.
    done: (c, s) => c.city.main.reports.some((r) => r.day >= s.saleDay),
  },
  {
    id: 'report',
    text: () => tr`<b>Конец дня — отчёт.</b> Сколько заработал и кто почему не зашёл. Первая неделя почти всегда в минусе — ты вкладываешься в известность. Дальше — сам!`,
    target: () => q('#panel .result-block') ?? q('#panel'),
    enter: (c) => {
      c.showReport();
      c.openDrawer();
    },
    ok: () => L('Играть дальше'),
  },
];

let activeCoachCleanup: (() => void) | null = null;

export function startCoach(c: Ctx, opts: { replay?: boolean } = {}): void {
  // Повторный запуск не должен оставлять второй обработчик и прежнюю паузу.
  activeCoachCleanup?.();
  // Для возвращающихся игроков обучение не принудительное; через меню его можно повторить.
  if (opened(c) && !opts.replay) {
    markDone();
    return;
  }
  const ring = document.createElement('div');
  ring.className = 'coach-ring';
  const bubble = document.createElement('div');
  bubble.className = 'coach-bubble';
  bubble.setAttribute('role', 'status');
  document.body.append(ring, bubble);

  let i = -1;
  let state: State = { reports: 0, saleDay: c.city.main.today };
  let firstSale: FirstSaleFact | null = null;
  let firstSaleDay = c.city.main.today;
  let enteredAt = 0;
  let scrolledFor = -1;
  let raf = 0;
  const shown = STEPS.filter((s) => !s.silent && !s.auto);

  const cleanup = () => {
    document.querySelectorAll('.coach-option').forEach((el) => el.classList.remove('coach-option'));
    cancelAnimationFrame(raf);
    listeners.delete(onSignal);
    saleListeners.delete(onSale);
    document.removeEventListener('click', onClick, true);
    ring.remove();
    bubble.remove();
    c.setPace('play');
    if (activeCoachCleanup === cleanup) activeCoachCleanup = null;
  };
  activeCoachCleanup = cleanup;

  const finish = (how: 'done' | 'skip') => {
    cleanup();
    markDone();
    goal(how === 'done' ? 'tutorial_done' : 'tutorial_skip', { step: STEPS[i]?.id ?? '' });
    // Пропустил обучение до шага с помещением — игра всё равно началась
    goalOnce('game_start', { tutorial: how === 'done' ? 'coach' : 'skip' });
  };

  const next = () => {
    i += 1;
    while (i < STEPS.length && STEPS[i].skip?.(c)) i += 1;
    if (i >= STEPS.length) return finish('done');
    const s = STEPS[i];
    state = { reports: c.city.main.reports.length, saleDay: firstSaleDay };
    enteredAt = performance.now();
    c.setPace(paceForCoachStep(s.id));
    s.enter?.(c);
    goal('tutorial_step', { step: s.id });
    if (s.id === 'open') goalOnce('game_start', { tutorial: 'coach' });
    render();
  };

  const render = () => {
    const s = STEPS[i];
    if (s.silent) {
      bubble.hidden = true;
      ring.hidden = true;
      return;
    }
    const n = shown.indexOf(s);
    bubble.hidden = false;
    bubble.dataset.step = s.id;
    bubble.innerHTML = `
      ${n >= 0 ? `<small>${tr`Шаг ${n + 1} из ${shown.length}`}</small>` : ''}
      ${paceForCoachStep(s.id) === 'inspect' ? `<small class="coach-time-note">⏸ ${L('Пауза')}</small>` : ''}
      <p>${bindShort(stepText(s))}</p>
      <div class="coach-actions">
        <button class="link" data-c="skip">${L('Пропустить обучение')}</button>
        ${s.ok ? `<button class="primary" data-c="ok">${s.ok()}</button>` : ''}
      </div>
      <i class="coach-arrow"></i>`;
  };

  const stepText = (s: Step): string => {
    if (s.id === 'first' && firstSale) return firstSaleText(firstSale);
    if (s.id === 'report') {
      const report = c.city.main.reports.at(-1);
      if (report) return firstDayResultText(report.guests, report.revenue, report.profit);
    }
    return s.text();
  };

  const onSale = (sale: CoachSale) => {
    if (firstSale || !c.city.main.cafe.opened) return;
    const resident = c.city.main.residents[sale.residentId];
    const item = c.city.main.cafe.menu.find((m) => m.id === sale.itemId);
    firstSale = {
      residentName: resident?.name ?? L('Покупатель'),
      itemName: item?.name ?? L('Заказ'),
      price: sale.price,
    };
    firstSaleDay = c.city.main.today;
    if (STEPS[i]?.id === 'guest') next();
  };
  saleListeners.add(onSale);

  const onSignal = (name: string) => {
    if (STEPS[i]?.signal?.(name)) next();
  };
  listeners.add(onSignal);

  // Нажатия по кнопкам игры: смена вкладки и цены приходят отсюда
  const onClick = (ev: Event) => {
    const el = ev.target as HTMLElement;
    const c2 = el.closest<HTMLElement>('[data-c]')?.dataset.c;
    if (c2 === 'skip') return finish('skip');
    if (c2 === 'ok') return next();
    const btn = el.closest<HTMLElement>('[data-action]');
    if (!btn) return;
    const { action, item } = btn.dataset;
    // После обработки игрой: панель успеет пересобраться
    setTimeout(() => {
      if (action === 'tab') coachSignal(`tab:${item}`);
      if (action === 'price-up' || action === 'price-down') coachSignal('price');
    }, 0);
  };
  document.addEventListener('click', onClick, true);

  let lastText = '';
  const frame = () => {
    raf = requestAnimationFrame(frame);
    const s = STEPS[i];
    if (!s) return;
    if (s.done?.(c, state) || (s.auto && performance.now() - enteredAt > s.auto)) return next();
    if (s.silent) return;
    // Текст шага может зависеть от того, что на экране (позиция меню открыта или нет)
    const text = stepText(s);
    if (text !== lastText) {
      lastText = text;
      render();
    }
    place(s);
  };

  const place = (s: Step) => {
    // Выбор между киоском и кафе: подсвечиваем оба действительных варианта.
    document.querySelectorAll<HTMLButtonElement>('#panel [data-action="open-cafe"]').forEach((button) => {
      button.classList.toggle('coach-option', s.id === 'open');
    });
    const vw = window.innerWidth;
    const vh = window.visualViewport?.height ?? window.innerHeight;
    const el = s.target?.() ?? null;
    let r = el?.getBoundingClientRect() ?? null;
    if (el && r && r.width) {
      // Цель за границей видимой части панели — прокручиваем к ней один раз за шаг.
      const clip = el.closest('#panel')?.getBoundingClientRect();
      const out = clip ? r.top < clip.top || r.bottom > clip.bottom : r.bottom < 0 || r.top > vh;
      if (out && scrolledFor !== i && el.id !== 'panel') {
        scrolledFor = i;
        el.scrollIntoView({ block: 'center', behavior: 'smooth' });
      }
      if (clip) {
        const top = Math.max(r.top, clip.top);
        const bottom = Math.min(r.bottom, clip.bottom);
        r = bottom > top ? new DOMRect(r.left, top, r.width, bottom - top) : null;
      }
    } else r = null;
    // Размер после CSS zoom, а не offsetHeight: положение рассчитываем в координатах окна.
    const scale = Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--ui')) || 1;
    bubble.style.width = `${Math.min(340, (vw - 24) / scale)}px`;
    const rect = bubble.getBoundingClientRect();
    const bw = rect.width;
    const bh = rect.height;
    const safeTop = (q('#topbar')?.getBoundingClientRect().bottom ?? 0) + 10;
    const big = !!r && r.height > vh * 0.4;
    ring.hidden = !r || big;
    if (r && !big) {
      const pad = 4;
      ring.style.left = `${r.left - pad}px`;
      ring.style.top = `${r.top - pad}px`;
      ring.style.width = `${r.width + pad * 2}px`;
      ring.style.height = `${r.height + pad * 2}px`;
    }
    const placement = placeCoachBubble(
      vw, vh, bw, bh, safeTop, big ? null : r && {
        left: r.left, top: r.top, width: r.width, height: r.height,
      },
    );
    bubble.style.left = `${placement.left}px`;
    bubble.style.top = `${placement.top}px`;
    const arrow = bubble.querySelector<HTMLElement>('.coach-arrow');
    if (arrow) {
      arrow.hidden = !placement.arrow;
      if (placement.arrow && r) {
        arrow.dataset.side = placement.arrow;
        arrow.style.left = `${Math.min(Math.max(16, r.left + r.width / 2 - placement.left), bw - 16)}px`;
      }
    }
  };

  next();
  frame();
}
