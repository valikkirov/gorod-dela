// Обучение в игре: подсказка показывает, куда нажать, и ждёт, пока игрок сделает это сам.
// Шаги: житель → его карточка → открыть помещение → меню → цена → скорость → первый гость → склад → наблюдение → отчёт дня.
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
import { STORAGE_NS } from './vkQa';
import { namedIcon } from './icons';
import { mentor, nextIdea, resumeLesson, type LessonState } from './coachStory';

const CHECKPOINT = `${STORAGE_NS}:coach-story-v1`;
const KEY = `${STORAGE_NS}:coach-done`;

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
    localStorage.removeItem(CHECKPOINT);
  } catch {
    /* приватный режим */
  }
}

function markDone(): void {
  try {
    localStorage.setItem(KEY, '1');
    localStorage.removeItem(CHECKPOINT);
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
  showResident: () => void;
  showStock: () => void;
  showOverview: () => void;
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
    text: () => tr`<b>Добро пожаловать!</b> Я здесь сорок лет живу. Утром все спешат. Нажмите на прохожего и узнайте, куда он идёт.`,
    signal: (n) => n === 'resident',
    done: opened,
    skip: opened,
  },
  {
    id: 'card',
    text: () => tr`Посмотрите, чего хочет ваш сосед и сколько готов заплатить. Что бы вы ему предложили?`,
    target: () => q('#panel .card-head') ?? q('#panel'),
    ok: () => L('Понятно'),
    skip: opened,
  },
  {
    id: 'open',
    text: () => tr`Я спроектировал эту улицу. У метро берут еду с собой, а в кафе можно посидеть и заказать ещё. Сравни аренду и выбери место.`,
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
    text: () => tr`Я бариста и студент. Первым делом смотрю на цены. Открой вкладку «Меню».`,
    target: () => q('#panel .subtabs button[data-item="menu"]') ?? q('#panel .tabs button:nth-child(2)'),
    enter: (c) => { c.showOverview(); c.openDrawer(); },
    done: () => !!q('#panel .menu-head'),
  },
  {
    id: 'price',
    text: () =>
      q('#panel [data-action="price-up"]')
        ? tr`Цена повыше оставит больше с одной продажи. А хватит ли мне стипендии? Попробуй «+» или «−».`
        : tr`Нажми на любую позицию меню.`,
    target: () => q('#panel [data-action="price-up"]') ?? q('#panel [data-action="item-toggle"]')
      ?? q('#panel .subtabs button[data-item="menu"]') ?? q('#panel .tabs button:nth-child(2)'),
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
    text: () => tr`Кто заглянет первым? Смотри на улицу. Если люди проходят мимо, открой «Обзор» и проверь причину.`,
    done: (c) => c.city.main.guestsServed > 0,
  },
  {
    id: 'first',
    text: () => tr`<b>Продажи уже есть.</b> Давай проверим, хватит ли продуктов для следующих заказов.`,
    ok: () => L('Дальше'),
  },
  {
    id: 'stock',
    text: () => L('Загляни на склад. Ночью автозаказ пополняет запас до уровня «Держать». Измени его или оставь как есть.'),
    target: () => q('#panel .stock li:has(.keep)') ?? q('#panel .stock'),
    enter: (c) => c.showStock(),
    skip: (c) => c.city.main.steps.stock !== undefined,
    done: (c) => c.city.main.steps.stock !== undefined,
    ok: () => L('Оставить как есть'),
  },
  {
    id: 'stockResult',
    text: () => L('Готово! Проверь, что заказано и сколько оставлено на будни. Поставка в шесть утра.'),
    skip: (c) => c.city.main.steps.stock === undefined,
    target: () => q('#panel .stock li:has(.keep)') ?? q('#panel .stock'),
    ok: () => L('Дальше'),
  },
  {
    id: 'plan',
    text: () => L('В «Обзоре» следи за причинами отказов. Если блюда нет в меню, закупка не поможет. В конце дня сверим цифры.'),
    enter: (c) => { c.showOverview(); c.openDrawer(); },
    target: () => q('#panel .insight-now'),
    ok: () => L('Наблюдать'),
  },
  {
    id: 'wait',
    text: () => '',
    silent: true,
    // Учитываем готовый отчёт, если он появился в том же тике, что и продажа.
    done: (c, s) => c.city.main.reports.some((r) => r.day >= s.saleDay),
  },
  {
    id: 'report',
    text: () => tr`<b>День завершён.</b> В отчёте видно, сколько заработано и почему люди не купили. Дальше ты решаешь сам.`, 
    target: () => q('#panel .result') ?? q('#panel'),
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
  let saved: LessonState | null = null;
  try { saved = JSON.parse(localStorage.getItem(CHECKPOINT) ?? 'null'); } catch { /* локальная подсказка необязательна */ }
  const sim = c.city.main;
  let start = opts.replay ? (opened(c) ? 'menu' : 'resident') : resumeLesson(saved, sim.seed, sim.today, opened(c));
  if (start === 'report' && !sim.reports.length) start = 'menu';
  if (!start) {
    return;
  }
  const ring = document.createElement('div');
  ring.className = 'coach-ring';
  const bubble = document.createElement('div');
  bubble.className = 'coach-bubble';
  bubble.setAttribute('role', 'status');
  document.body.append(ring, bubble);

  let i = STEPS.findIndex(step => step.id === start) - 1;
  let state: State = { reports: 0, saleDay: c.city.main.today };
  let firstSale: FirstSaleFact | null = null;
  let firstSaleDay = c.city.main.today;
  let scrolledFor = -1;
  let raf = 0;
  let visitedStock = false;

  const cleanup = () => {
    document.querySelectorAll('.coach-option').forEach((el) => el.classList.remove('coach-option'));
    cancelAnimationFrame(raf);
    listeners.delete(onSignal);
    saleListeners.delete(onSale);
    document.removeEventListener('click', onClick, true);
    q('#drawer')?.style.removeProperty('--coach-limit');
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
    while (i < STEPS.length && (STEPS[i].skip?.(c) || (STEPS[i].id === 'stockResult' && !visitedStock))) i += 1;
    if (i >= STEPS.length) return finish('done');
    const s = STEPS[i];
    if (s.id === 'stock') visitedStock = true;
    state = { reports: c.city.main.reports.length, saleDay: firstSaleDay };
    try {
      localStorage.setItem(CHECKPOINT, JSON.stringify({ step: s.id, seed: sim.seed, day: sim.today }));
    } catch { /* игра работает и без доступа к хранилищу */ }
    c.setPace(paceForCoachStep(s.id));
    s.enter?.(c);
    goal('tutorial_step', { step: s.id });
    if (s.id === 'open') goalOnce('game_start', { tutorial: 'coach' });
    render();
  };

  const render = () => {
    const s = STEPS[i];
    if (bubble.dataset.step !== s.id) bubble.scrollTop = 0;
    bubble.dataset.step = s.id;
    q('#drawer')?.style.removeProperty('--coach-limit');
    if (s.silent) {
      bubble.hidden = true;
      ring.hidden = true;
      return;
    }
    const speaker = mentor(s.id);
    const chapter = ['resident','card'].includes(s.id) ? L('Знакомство с улицей')
      : s.id === 'open' ? L('Выбор места') : ['stock','stockResult'].includes(s.id) ? L('Запасы')
      : s.id === 'plan' ? L('Первое наблюдение') : s.id === 'report' ? L('Итоги дня') : L('Первая продажа');
    bubble.hidden = false;
    bubble.innerHTML = `
      <div class="coach-speaker">${namedIcon('reg-' + speaker.id, 'coach-face')}
        <div><b>${speaker.name}</b><small>${chapter}${paceForCoachStep(s.id) === 'inspect' ? ' · ⏸ ' + L('Пауза') : ''}</small></div>
      </div>
      <p>${bindShort(stepText(s))}</p>
      <div class="coach-actions">
        <button class="link" data-c="skip">${L('Пропустить обучение')}</button>
        ${s.id === 'resident' ? `<button class="primary" data-c="resident">${L('Покажите жителя')}</button>` : ''}
        ${s.ok ? `<button class="primary" data-c="ok">${s.ok()}</button>` : ''}
      </div>
      <i class="coach-arrow"></i>`;
  };

  const stepText = (s: Step): string => {
    if (s.id === 'menu' && sim.cafe.premisesId === 'kiosk') {
      return L('Киоск у метро! Перед парами я бы взял кофе. Открой «Меню» — посмотрим, что мне по карману.');
    }
    if (s.id === 'menu' && sim.cafe.premisesId === 'cafe') {
      return L('В кафе я люблю посидеть с конспектами. Открой «Меню» — посмотрим, что взять к кофе.');
    }
    if (s.id === 'price' && !q('#panel .menu-head')) return L('Вернись во вкладку «Меню», чтобы посмотреть цены.');
    if (s.id === 'guest' && c.speed() === 0) return L('Город на паузе. Нажми ▶, когда будешь готов продолжить.');
    if (s.id === 'first' && firstSale) return firstSaleText(firstSale);
    if (s.id === 'report') {
      const report = c.city.main.reports.at(-1);
      if (report) return firstDayResultText(report.guests, report.revenue, report.profit) + ' ' + nextIdea(report);
    }
    return s.text();
  };

  const onSale = (sale: CoachSale) => {
    if (firstSale || !c.city.main.cafe.opened || STEPS[i]?.id !== 'guest') return;
    const resident = c.city.main.residents[sale.residentId];
    const item = c.city.main.cafe.menu.find((m) => m.id === sale.itemId);
    firstSale = {
      residentName: resident?.name ?? L('Покупатель'),
      itemName: item?.name ?? L('Заказ'),
      price: sale.price,
    };
    firstSaleDay = c.city.main.today;
    next();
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
    if (c2 === 'resident') return c.showResident();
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
    if (q('.menu-overlay')) return;
    if (s.id === 'guest' && sim.reports.length && sim.today > state.saleDay && !sim.guestsServed) {
      i = STEPS.findIndex(step => step.id === 'report') - 1;
      return next();
    }
    if (s.done?.(c, state)) return next();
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
    // В широком режиме оставляем всю панель свободной. На телефоне делим
    // доступную высоту между подсказкой и прокручиваемым листом.
    const drawer = q('#drawer');
    const desktop = window.matchMedia('(min-width: 900px)').matches;
    const safeTop = (q('#topbar')?.getBoundingClientRect().bottom ?? 0) + 10;
    const panelStep = !!el?.closest('#drawer');
    const rightEdge = desktop && drawer ? drawer.getBoundingClientRect().left - 4 : vw;
    const available = vh - safeTop - 16;
    const reserve = panelStep && !desktop ? Math.min(180, available / 2) : 0;
    bubble.style.width = `${Math.min(340, (rightEdge - 24) / scale)}px`;
    bubble.style.maxHeight = `${Math.max(60, available - reserve) / scale}px`;
    const rect = bubble.getBoundingClientRect();
    const bw = rect.width;
    const bh = rect.height;
    if (drawer && panelStep && !desktop) {
      drawer.style.setProperty('--coach-limit', `${Math.floor(available - bh)}px`);
    } else drawer?.style.removeProperty('--coach-limit');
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
      rightEdge, vh, bw, bh, safeTop, big || (panelStep && !desktop) ? null : r && {
        left: r.left, top: r.top, width: r.width, height: r.height,
      },
    );
    bubble.style.left = `${placement.left / scale}px`;
    bubble.style.top = `${placement.top / scale}px`;
    const arrow = bubble.querySelector<HTMLElement>('.coach-arrow');
    if (arrow) {
      arrow.hidden = !placement.arrow;
      if (placement.arrow && r) {
        arrow.dataset.side = placement.arrow;
        arrow.style.left = `${Math.min(Math.max(16, r.left + r.width / 2 - placement.left), bw - 16) / scale}px`;
      }
    }
  };

  next();
  frame();
}
