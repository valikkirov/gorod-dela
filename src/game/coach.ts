// Обучение в игре: подсказка показывает, куда нажать, и ждёт, пока игрок сделает это сам.
// Шаги: житель → его карточка → открыть помещение → меню → цена → скорость → первый гость → склад → наблюдение → отчёт дня.
// Пока игрок наблюдает, город движется медленно; чтение и первые решения защищены паузой.
// VK SDK и ручная пауза игрока имеют приоритет над темпом обучения.
// Старые карточки «Как играть» остались справкой — по кнопке внизу панели.
import kioskFront from './art/cards/card-kiosk.webp';
import cafeFront from './art/cards/card-cafe.webp';
import { advice, nextTarget, type Destination } from './lessonAdvice';
import { formatMoney as money, PREMISES } from '../sim/economy';
import { formatClock, isWeekend, weekday } from '../sim/clock';
import { CATALOG, REJECT_LABEL, type ItemKind, type RejectReason } from '../sim/cafe';
import { ingredient, recipeOf, type IngredientId } from '../sim/stock';
import type { City } from '../sim/city';
import { bindShort } from '../sim/heroes';
import { L, tr } from '../sim/i18n';
import { goal, goalOnce } from './metrika';
import { paceForCoachStep, type CoachPace } from './coachPace';
import { placeCoachBubble } from './coachLayout';
import { escapeCoachHtml as esc } from './coachFirstSale';
import { STORAGE_NS } from './vkQa';
import { namedIcon } from './icons';
import { mentor, resumeLesson, type LessonState, type StockDecision } from './coachStory';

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
  run: (speed: number) => void;
  want: () => ItemKind | undefined;
  tab: (tab: Destination) => void;
  openDrawer: () => void;
  collapseDrawer: () => void;
  setPace: (pace: CoachPace) => void;
  residentId: () => number | undefined;
  showResident: (id?: number) => void;
  showStock: () => void;
  showOverview: () => void;
  showReport: () => void;
}

const q = <T extends HTMLElement = HTMLElement>(sel: string): T | null => document.querySelector<T>(sel);
const opened = (c: Ctx): boolean => c.city.main.cafe.opened;

let activeCoachCleanup: (() => void) | null = null;

export function startCoach(c: Ctx, opts: { replay?: boolean } = {}): void {
  // Повторный запуск не должен оставлять второй обработчик и прежнюю паузу.
  activeCoachCleanup?.();
  // Для возвращающихся игроков обучение не принудительное; через меню его можно повторить.
  let saved: LessonState | null = null;
  try {
    saved = JSON.parse(localStorage.getItem(CHECKPOINT) ?? 'null');
  } catch {
    /* локальная подсказка необязательна */
  }
  const sim = c.city.main;
  let start = opts.replay
    ? opened(c)
      ? 'topics'
      : 'resident'
    : resumeLesson(saved, sim.seed, sim.today, opened(c));
  if (!start) return;
  const replay = start === 'topics';
  const cafe = sim.cafe;
  const stock = cafe.stock;
  const ring = document.createElement('div');
  const bubble = document.createElement('div');
  ring.className = 'coach-ring';
  bubble.className = 'coach-bubble';
  bubble.setAttribute('role', 'status');
  document.body.append(ring, bubble);

  let step = '',
    scrolledFor = '',
    message = '',
    raf = 0,
    compact = false;
  let guess = saved?.seed === sim.seed && !opts.replay ? saved.guess : undefined;
  let pending: 'cafe' | 'kiosk' | undefined;
  let paying = false;
  let saleId = cafe.openingStory?.first?.itemId ?? '',
    stockId: IngredientId | undefined;
  let stockMode = '';
  let prices = new Map<string, number>();
  let began = sim.time,
    activeMinutes = 0,
    day = sim.today;
  const shown = new Set<string>();
  let notice = '', noticeUntil = 0, nextNotice = 0;
  const report = () => sim.reports.at(-1);
  const recommendation = () => advice(report()!, cafe.premises.kinds, cafe.equipment);
  const group = (kind?: ItemKind) =>
    kind === 'coffee' || kind === 'tea' ? 'drink' : kind === 'snack' ? 'snack' : kind === 'lunch' ? 'lunch' : undefined;
  const menuButton = () => q('#panel .subtabs button[data-item="menu"]') ?? q('#panel .tabs button:nth-child(2)');
  const stockRow = () => q(`#panel [data-action="keep-up"][data-item="${stockId}"]`)?.closest('li') ?? null;
  const selectedPrice = () => q('#panel [data-action="price-up"]')?.dataset.item;
  const reasons = () =>
    (Object.entries(cafe.today.missed) as [RejectReason, number][])
      .filter(([k, n]) => k !== 'not-open' && k !== 'mood' && n > 0)
      .sort((a, b) => b[1] - a[1]);
  const target = (): HTMLElement | null => {
    switch (step) {
      case 'card':
        return q('#panel .card-head') ?? q('#panel');
      case 'open':
        return q('#panel .premises-list') ?? q('#panel');
      case 'menu':
        return menuButton() ?? q('#panel');
      case 'price':
        return (
          q('#panel .price-row') ?? q('#panel [data-action="item-toggle"]') ?? q('#panel .menu-head') ?? menuButton()
        );
      case 'stock':
        return stockRow() ?? q('#panel');
      case 'plan':
        return q('#panel .insight-now') ?? q('#panel');
      case 'quiet':
        return q('#panel .insight-now') ?? q('#panel');
      case 'report':
        return q('#panel .result') ?? q('#panel');
      case 'detail': {
        const a = recommendation();
        return (
          q(
            a.cause === 'no-item'
              ? '#panel .sold.lesson-demand'
              : a.cause
                ? '#panel .reasons'
                : '#panel .lesson-sales',
          ) ?? q('#panel')
        );
      }
      default:
        return ['resident', 'guest', 'wait', 'speed'].includes(step) ? null : q('#panel');
    }
  };

  function cleanup() {
    cancelAnimationFrame(raf);
    listeners.delete(onSignal);
    saleListeners.delete(onSale);
    document.removeEventListener('click', onClick, true);
    document.querySelectorAll('.coach-option').forEach((el) => el.classList.remove('coach-option'));
    q('#drawer')?.style.removeProperty('--coach-limit');
    ring.remove();
    bubble.remove();
    c.setPace('play');
    activeCoachCleanup = null;
  }
  activeCoachCleanup = cleanup;
  function finish(skip = false) {
    cleanup();
    markDone();
    goal(skip ? 'tutorial_skip' : 'tutorial_done', { step });
    goalOnce('game_start', { tutorial: skip ? 'skip' : 'coach' });
  }
  let decision: StockDecision | undefined;

  // Восстанавливаем только текст по данным склада, не повторяя покупку или настройку.
  function confirmation(d?: StockDecision): string {
    if (!d) return '';
    if (d.kind === 'leave') return L('Оставляем прежний запас. Проверим, хватит ли его.');
    const { id, old, value, kind } = d;
    if (!ingredient(id) || !Number.isFinite(old) || !Number.isFinite(value) || old < 0 || value < 0) return '';
    const prefix = ingredient(id).name + '. ';
    if (kind === 'order') {
      if (stock.pending[id] !== value || value <= old) return '';
      return prefix + tr`Добавлено в заказ ${value - old}. Поставка в 06:00.`;
    }
    if (kind !== 'weekday' && kind !== 'weekend') return '';
    const off = kind === 'weekend';
    if ((off ? stock.keepWeekend : stock.keep)[id] !== value) return '';
    return prefix + (off ? L('Выходные') : L('Будни')) +
      ` · ${old} → ${value}. ` + L('Ближайшая цель') + ' · ' +
      nextTarget(sim.today, (day) => !!cafe.hoursOn(day), stock.keep[id], stock.keepWeekend[id]);
  }

  function go(id: string) {
    step = id;
    if (step === 'open') pending = undefined;
    if (step === 'wait') {
      notice = L('В полночь сверим цифры. А пока город в вашем распоряжении!');
      noticeUntil = sim.time + 35;
      c.showOverview();
    }
    if (step === 'menu' && !replay) {
      c.tab('menu');
      step = 'price';
    }
    compact = false;
    scrolledFor = '';
    if (step === 'report' && !report()) step = 'plan';
    if (step === 'stockResult') {
      message = confirmation(decision);
      if (!message) step = 'stock';
    }
    try {
      localStorage.setItem(CHECKPOINT, JSON.stringify({
        step, seed: sim.seed, day: sim.today, guess, replay,
        residentId: step === 'card' ? c.residentId() : undefined,
        decision: step === 'stockResult' ? decision : undefined,
      }));
    } catch {
      /* The lesson also works without storage. */
    }
    c.setPace(paceForCoachStep(step));
    goal('tutorial_step', { step });
    switch (step) {
      case 'open':
        goalOnce('game_start', { tutorial: 'coach' });
        c.showOverview();
        c.openDrawer();
        break;
      case 'topics':
      case 'menu':
      case 'plan':
        c.showOverview();
        c.openDrawer();
        break;
      case 'price':
        prices = new Map(cafe.menu.map((m) => [m.id, m.price]));
        break;
      case 'speed':
      case 'guest':
      case 'wait':
        c.collapseDrawer();
        began = sim.time;
        day = sim.today;
        nextNotice = sim.time + 15;
        break;
      case 'stock': {
        stockMode = '';
        const recipe = recipeOf(saleId);
        const used = new Set(cafe.menu.flatMap((m) => Object.keys(recipeOf(m.id))) as IngredientId[]);
        stockId = [...used]
          .filter((id) => id !== 'oven')
          .sort((a, b) => Number(!!recipe[b]) - Number(!!recipe[a]) || stock.qty(a) - stock.qty(b))[0];
        c.showStock();
        break;
      }
      case 'report':
      case 'detail':
        c.showReport();
        c.openDrawer();
        if (step === 'detail' && report()!.profit < 0) {
          const details = q<HTMLDetailsElement>('#panel .fin-details');
          if (details) details.open = true;
        }
        break;
    }
    render();
  }

  const actions = new Map<string, () => void>();
  function render() {
    const speaker = mentor(step === 'venue' || (step === 'first' && guess) ? 'memory' : step);
    const chapter = ['resident', 'card', 'guess'].includes(step)
      ? 1
      : ['open', 'venue'].includes(step)
        ? 2
        : ['menu', 'price', 'reaction'].includes(step)
          ? 3
          : ['speed', 'guest', 'first', 'memory', 'quiet'].includes(step)
            ? 4
            : ['stock', 'stockResult', 'plan', 'wait'].includes(step)
              ? 5
              : 6;
    actions.clear();
    let text = message,
      buttons = '';
    const button = (key: string, label: string, fn: () => void, primary = false) => {
      actions.set(key, fn);
      buttons += `<button class="${primary ? 'primary' : 'secondary'}" data-c="${key}">${label}</button>`;
    };
    const forward = (id: string, label = L('Дальше')) => button('ok', label, () => go(id), true);
    const exit = () => button('finish', L('Играть дальше'), () => finish(), true);
    const again = () => forward('topics', L('Ещё подсказка'));
    const run = (speed: number) => {
      c.run(speed);
      go('guest');
    };
    switch (step) {
      case 'topics':
        text = L('С чего начнём? Давай проверим твоё заведение.');
        button('prices', L('Цены'), () => go('menu'));
        button('stock', L('Запасы'), () => go('stock'));
        button('results', L('Итоги'), () => go('report'));
        break;
      case 'resident':
        text = L(
          'Доброе утро! Я Зинаида Петровна. Сорок лет живу на Кленовой. Открываете кафе? Приглядитесь к нашим соседям.',
        );
        button('resident', L('Показать жителя'), c.showResident, true);
        button('direct', L('Сразу к выбору места'), () => go('open'));
        break;
      case 'card': {
        const person = sim.residents[c.residentId() ?? -1];
        text = L('Что предложим соседу? Посмотрите на маршрут и бюджет.');
        const other = sim.residents.find(r => r.walking && r.kind !== person?.kind)
          ?? sim.residents.find(r => r.kind !== person?.kind);
        const offer = (id: string, kind: 'coffee' | 'snack', key: string) => {
          const item = cafe.menu.find(m => m.id === id);
          if (!item || !person) return;
          button(key, esc(item.name) + '<br>' + money(item.price), () => {
            const limit = person.budget[kind];
            message = item.price > limit
              ? tr`Дороговато. Бюджет — ${money(limit)}.`
              : L('По карману! А что будут брать чаще за весь день?');
            if (item.price > limit) message += ' ' + L('А что будут брать чаще за весь день?');
            go('guess');
          });
        };
        offer('americano', 'coffee', 'drink');
        offer('croissant', 'snack', 'snack');
        offer('cappuccino', 'coffee', 'milk');
        if (other) button('other', L('Другой житель'), () => { c.showResident(other.id); go('card'); });
        button('look', L('Пока присмотрюсь'), () => {
          message = L('А что будут брать чаще за весь день?');
          go('guess');
        });
        break;
      }
      case 'guess': {
        const choose = (pick: LessonState['guess']) => { guess = pick; go('open'); };
        button('drink', L('Напиток'), () => choose('drink'));
        button('snack', L('Перекус'), () => choose('snack'));
        button('lunch', L('Обеды'), () => choose('lunch'));
        button('look', L('Пока присмотрюсь'), () => choose(undefined));
        break;
      }
      case 'open': {
        const id = pending;
        if (id) {
          const pr = PREMISES[id];
          text = esc(pr.name) + ' · ' + tr`Аренда в день ${money(pr.rentPerDay)}. Останется ${money(sim.cash - pr.openingCost)}.`;
          button('buy', tr`Открыть за ${money(pr.openingCost)}`, () => {
            const btn = q<HTMLButtonElement>(`#panel [data-action="open-cafe"][data-item="${id}"]`);
            if (!btn || btn.disabled || opened(c)) return go('open');
            paying = true;
            try { btn.click(); } finally { paying = false; }
            go(opened(c) ? 'venue' : 'open');
          }, true);
          button('back', L('К сравнению'), () => go('open'));
          break;
        }
        text = guess === 'lunch'
          ? L('Для обедов нужны кафе, плита и вытяжка. В киоске кухни нет.')
          : L('У метро берут с собой. В кафе можно присесть и заказать ещё. Где откроемся?');
        if (!q('#panel [data-action="open-cafe"]')) button('places', L('К выбору места'), () => go('open'));
        break;
      }
      case 'venue':
        text = L('С открытием!') + ' ' + esc(cafe.title) + '<br>' +
          (cafe.premises.seats ? L('Столик у окна я уже присмотрела!') : L('Теперь за чаем далеко ходить не придётся!'));
        button('ok', L('Посмотреть меню'), () => go('menu'), true);
        if (q('#panel [data-action="rename-input"]')) {
          text = L('Введите название и нажмите «Готово».');
          buttons = '';
        } else if (q('#panel [data-action="rename"]')) {
          button('rename', L('Переименовать'), () => q('#panel [data-action="rename"]')?.click());
        }
        break;
      case 'menu':
        text = L(
          'Между парами у меня десять минут. Если всё потрачу на кофе, чем перекушу? Открой вкладку «Меню» заведения.',
        );
        if (!menuButton()) button('return', L('К меню заведения'), () => c.tab('menu'));
        break;
      case 'price': {
        const m = cafe.menu.find((m) => m.id === selectedPrice());
        text = m
          ? tr`${esc(m.name)} за ${money(m.price)}. А мне ещё на круассан хватит?` +
            (m.price < m.cost ? ' ' + tr`Ниже себестоимости на ${money(m.cost - m.price)}.` : '')
          : cafe.menu.length
            ? L('Нажми на позицию, чтобы проверить цену. Можно оставить всё как есть.')
            : L('Пока пусто. Выбери позицию через «Добавить» или продолжай без неё.');
        if (!q('#panel .menu-head')) button('return', L('К меню заведения'), () => c.tab('menu'));
        button(
          'keep',
          m ? (m.price === prices.get(m.id) ? tr`Оставить ${money(m.price)}` : tr`Установить ${money(m.price)}`) : L('Оставить как есть'),
          () => {
            const before = m && prices.get(m.id);
            message = !m || before === undefined || before === m.price
              ? L('Ага, понял. Сейчас мелочь пересчитаю.')
              : m.price < before ? L('О, тогда ещё раз гляну на выпечку!') : L('Хм… А чай у вас почём?');
            go(replay ? 'reaction' : 'speed');
          },
          true,
        );
        break;
      }
      case 'reaction':
      case 'stockResult':
        if (replay) {
          again();
          exit();
        } else forward(step === 'reaction' ? 'speed' : 'wait', L('Наблюдать'));
        break;
      case 'speed':
        text = (message ? '<b>' + mentor('price').name + '</b> · ' + message + '<br>' : '') + L('Кто зайдёт первым?');
        button('normal', L('В обычном темпе'), () => run(1));
        button('fast', L('Ускорить до ×2'), () => run(2), true);
        break;
      case 'guest':
      case 'wait': {
        const open = cafe.isOpenAt(sim.minute),
          next = cafe.nextOpening(sim.minute);
        text =
          step === 'wait'
            ? notice || L('В полночь Марина покажет итоги.')
            : open
              ? L('Ждём первый заказ')
              : next
                ? tr`До открытия · дней ${next.inDays}, время ${formatClock(next.at)}`
                : L('Нет рабочих дней в графике.');
        if (!c.speed()) button('run', L('Запустить время'), () => c.run(1), true);
        if (!open && step === 'guest') button('hours', L('Часы работы'), () => c.tab('hours'));
        else
          button('overview', L('К обзору'), () => {
            c.showOverview();
            c.openDrawer();
          });
        break;
      }
      case 'first':
        if (guess) text += '<br>' + (guess === group(cafe.menu.find(m => m.id === saleId)?.kind)
          ? L('Вы угадали! Посмотрим, что будет к вечеру.') : L('А начали с другого. День только начинается!'));
        forward('stock', L('Проверить запасы'));
        break;
      case 'memory':
        text =
          guess === group(cafe.menu.find((m) => m.id === saleId)?.kind)
            ? L('Помните вашу догадку? Первым делом взяли именно это!')
            : L('А начали с другого. Вот чем мне нравится наше окно.');
        forward('stock', L('Проверить запасы'));
        break;
      case 'quiet':
        button('overview', L('Посмотреть причину'), () => {
          c.tab('overview');
          c.openDrawer();
          q('#panel .insight-now')?.scrollIntoView({ block: 'center', behavior: 'instant' });
        });
        forward('stock', L('Проверить запасы'));
        break;
      case 'stock': {
        const id = stockId;
        if (!id || !stockRow()) {
          text = L('Проверь, какие продукты нужны для меню.');
          if (id) button('stock', L('Открыть склад'), c.showStock);
          forward(replay ? 'topics' : 'plan');
          break;
        }
        text = ingredient(id).name + ' · ' + tr`остаток ${stock.qty(id)}` + '. ';
        if (!stockMode && !replay) {
          const days = Array.from({length: 7}, (_, i) => sim.today + i + 1);
          const day = days.find(d => cafe.hoursOn(weekday(d)));
          const value = day && (isWeekend(day) ? stock.keepWeekend : stock.keep)[id];
          text += day ? L('Ночью учтём остаток и заказы в пути.') + ' ' +
            nextTarget(sim.today, d => !!cafe.hoursOn(d), stock.keep[id], stock.keepWeekend[id])
            : L('Нет рабочих дней в графике.');
          button('leave', value !== undefined ? tr`Оставить ${value}` : L('Наблюдать'), () => go('wait'), true);
          if (day) button('target', L('Настроить запас'), () => { stockMode = 'keep'; render(); });
          else button('hours', L('Часы работы'), () => c.tab('hours'));
          break;
        }
        if (!stockMode)
          text +=
            id === 'beans'
              ? L('Я беру кофе по пути в офис. Хватит зерна к утру?')
              : L('Проверим запас к следующей смене?');
        else
          text +=
            stockMode === 'orders'
              ? L('Выбери партию по количеству и цене. Поставка в 06:00.')
              : L('Измени цель кнопкой − или +. Ночью учтём остаток и поставки в пути.');
        const focus = (mode: string) => {
          stockMode = mode;
          render();
          stockRow()
            ?.querySelector('.' + mode)
            ?.scrollIntoView({ block: 'nearest' });
        };
        if (stockMode !== 'keep') button('target', L('Настроить запас'), () => focus('keep'));
        if (stockMode !== 'orders') button('batch', L('Заказать партию'), () => focus('orders'));
        button('leave', L('Оставить как есть'), () => {
          decision = { kind: 'leave' };
          go(replay ? 'stockResult' : 'wait');
        });
        break;
      }
      case 'plan':
        text = replay
          ? L('Отчёта пока нет. До полуночи смотри «Обзор».')
          : L('В «Обзоре» видно, почему гости уходят. В полночь сверим цифры.');
        forward('wait', L('Наблюдать'));
        if (replay) {
          again();
          exit();
        }
        break;
      case 'report':
      case 'detail': {
        const r = report()!,
          a = recommendation();
        const title = tr`День ${r.day} · гостей ${r.guests} · выручка ${money(r.revenue)}`;
        if (step === 'report' && !replay) {
          text = title + '. ' + a.result;
          if (guess && r.guests) {
            const n = [...CATALOG, ...cafe.own].filter(x => group(x.kind) === guess)
              .reduce((sum, item) => sum + (r.sold[item.id] ?? 0), 0);
            const label = guess === 'drink' ? L('Напиток') : guess === 'lunch' ? L('Обеды') : L('Перекус');
            text += '<br><b>' + mentor('memory').name + '</b> · ' +
              (guess === 'lunch' && !n && r.missingKinds.lunch
                ? tr`Спрашивали обеды · ${r.missingKinds.lunch}.`
                : tr`Помните ваш выбор «${label}»? За день продано ${n}.`);
          }
          if (a.cause || !r.guests) text += '<br>' + a.detail;
          if (cafe.openingStory?.result && cafe.openingStory.day === r.day)
            text = '🏅 ' + L('Первый шаг') + ' · ' + text;
          if (a.to && a.label && (a.cause || !r.guests)) button('action', a.label, () => {
            finish();
            c.tab(a.to!);
          });
          exit();
          break;
        }
        if (step === 'report') {
          text = title + '. ' + a.result + ' ' + (a.cause ? REJECT_LABEL[a.cause] + ' · ' + a.n + '.' : a.detail);
          if (!r.guests && a.cause) text += ' ' + L('Сегодня без заказов.');
          forward('detail', a.cause === 'no-item' ? L('Что искали?') : L('Разобраться'));
          if (r.profit < 0)
            button('expenses', L('Разобрать расходы'), () => {
              const el = q<HTMLDetailsElement>('#panel .fin-details');
              if (el) {
                el.open = true;
                compact = true;
                render();
                el.scrollIntoView({ block: 'start' });
              }
            });
        } else {
          text = a.detail;
          if (guess && !replay) {
            const count = [...CATALOG, ...cafe.own]
              .filter((item) => group(item.kind) === guess)
              .reduce((n, item) => n + (r.sold[item.id] ?? 0), 0);
            const category = guess === 'drink' ? L('Напиток') : L('Перекус');
            const line = !r.guests
              ? L('Завтра я опять у окна. Поглядим вместе, кто пойдёт мимо.')
              : count
                ? tr`Помните ваш выбор «${category}»? За день продано ${count}.`
                : L('Мы с вами гадали, а теперь знаем, что здесь берут.');
            text += '<br><b>' + mentor('memory').name + '</b> · ' + line;
          }
          if (a.to && a.label)
            button('action', a.label, () => {
              finish();
              c.tab(a.to!);
              if (a.cause === 'rival') q('#panel .rival')?.scrollIntoView({ block: 'start' });
            });
          if (!a.to) button('back', L('К отчёту'), () => go('report'));
        }
        if (replay) again();
        exit();
        break;
      }
    }
    const final = step === 'report' || step === 'detail';
    const small = ['guest', 'wait'].includes(step);
    const canFold = !small && step !== 'resident';
    const title = replay
      ? L('Подсказки')
      : `${chapter}/6 · ${[L('По соседству'), L('Выбор места'), L('Цена'), L('Открываемся'), L('Запасы'), L('Итоги дня')][chapter - 1]}`;
    bubble.dataset.step = step;
    bubble.classList.toggle('stock-brief', !replay && step === 'stock' && !stockMode);
    bubble.classList.toggle('folded', compact);
    bubble.classList.toggle('watch', small);
    const opening = step === 'venue' && !replay && !compact && !q('#panel [data-action="rename-input"]')
      ? `<div class="lesson-opening" aria-hidden="true"><img src="${cafe.premisesId === 'kiosk' ? kioskFront : cafeFront}" alt=""></div>`
      : '';
    bubble.innerHTML = `<div class="coach-speaker">${namedIcon('reg-' + speaker.id, 'coach-face')}
      <div><b>${speaker.name}</b><small>${title}${paceForCoachStep(step) === 'inspect' ? ' · ' + L('Пауза обучения') : ''}</small></div>
      ${canFold ? `<button class="secondary fold" data-c="fold" aria-expanded="${!compact}">${compact ? L('Открыть') : L('Свернуть')}</button>` : ''}</div>
      ${opening}<p>${bindShort(text)}</p><div class="coach-actions">${buttons}
      ${final ? '' : `<button class="link" data-c="skip">${replay ? L('Закрыть подсказки') : L('Пропустить обучение')}</button>`}</div>`;
    bubble.scrollTop = 0;
  }

  function onClick(e: Event) {
    const el = (e.target as HTMLElement).closest<HTMLElement>('button');
    if (!el) return;
    const { c: key, action, item, weekend } = el.dataset;
    if (key && bubble.contains(el)) {
      if (key === 'skip') return finish(true);
      if (key === 'fold') {
        compact = !compact;
        render();
        return;
      }
      actions.get(key)?.();
      return;
    }
    if (!action || !item || !el.closest('#panel')) return;
    if (!paying && !opened(c) && action === 'open-cafe' && (item === 'kiosk' || item === 'cafe')) {
      e.preventDefault();
      e.stopPropagation();
      if (step !== 'open') go('open');
      pending = item;
      compact = false;
      render();
      return;
    }
    if (step !== 'stock' || !['keep-up', 'keep-down', 'order'].includes(action)) return;
    const id = item as IngredientId,
      off = weekend === 'true';
    const amount = () => (action === 'order' ? (stock.pending[id] ?? 0) : (off ? stock.keepWeekend : stock.keep)[id]);
    const old = amount();
    setTimeout(() => {
      if (!bubble.isConnected || step !== 'stock') return;
      const value = amount();
      if (old === value) {
        stockMode = '';
        render();
        bubble.querySelector('p')!.textContent = L('Без изменений. Проверь доступные средства и лимиты.');
        return;
      }
      decision = { kind: action === 'order' ? 'order' : off ? 'weekend' : 'weekday', id, old, value };
      go('stockResult');
    }, 0);
  }
  function onSale(sale: CoachSale) {
    if (step !== 'guest') return;
    const item = cafe.menu.find((m) => m.id === sale.itemId);
    saleId = sale.itemId;
    const who = sim.residents[sale.residentId];
    message = '<b>' + L('Первая продажа!') + '</b> ' +
      (who ? esc(who.name) + ' · ' : '') + (item ? esc(item.name) + ' · ' : '') + money(sale.price);
    go('first');
  }
  function onSignal(name: string) {
    if (step === 'resident' && name === 'resident') go('card');
  }
  listeners.add(onSignal);
  saleListeners.add(onSale);
  document.addEventListener('click', onClick, true);

  let previous = '';
  function frame() {
    raf = requestAnimationFrame(frame);
    if (q('.menu-overlay')) return;
    if (['resident', 'card', 'open', 'guess'].includes(step) && opened(c)) go('venue');
    if (step === 'menu' && q('#panel .menu-head')) go('price');
    if (step === 'guest' || step === 'wait') {
      if (sim.today > day && report()) return go('report');
      if (step === 'guest') {
        if (cafe.isOpenAt(sim.minute)) activeMinutes += Math.max(0, sim.time - began);
        began = sim.time;
        if (activeMinutes >= 60) {
          const top = reasons()[0];
          message =
            L('Пока тихо. Проверим, всё ли готово?') + (top ? ' ' + REJECT_LABEL[top[0]] + ' · ' + top[1] : '');
          return go('quiet');
        }
      } else {
        if (notice && sim.time >= noticeUntil) notice = '';
        if (!notice && sim.time >= nextNotice && shown.size < 3) {
          const offer = (id: string, line: string) => {
            if (notice || shown.has(id)) return;
            shown.add(id);
            notice = line;
            noticeUntil = sim.time + 55;
          };
          if (cafe.queue.length >= 3) offer('queue', L('Лёша · Ого, какая очередь! Я так на пару опоздаю.'));
          if (stock.qty('milk') === 3) offer('milk', L('Марина · Молока осталось всего на три порции.'));
          if (cafe.today.missed.unaware) offer('unaware', L('Зинаида · О вас ещё не все соседи знают!'));
          nextNotice = sim.time + (notice ? 180 : 5);
        }
      }
    }
    const key = [
      step,
      selectedPrice(),
      !!q('#panel [data-action="rename-input"]'),
      !!q('#panel [data-action="rename"]'),
      cafe.title,
      c.residentId(),
      c.speed(),
      notice,
      !!stockRow(),
      !!menuButton(),
      cafe.isOpenAt(sim.minute),
      cafe.menu.find((m) => m.id === selectedPrice())?.price,
    ].join('/');
    if (key !== previous) {
      previous = key;
      render();
    }
    place();
  }
  const place = () => {
    // Выбор между киоском и кафе: подсвечиваем оба действительных варианта.
    document.querySelectorAll<HTMLButtonElement>('#panel [data-action="open-cafe"]').forEach((button) => {
      button.classList.toggle('coach-option', step === 'open');
    });
    const vw = window.innerWidth;
    const vh = window.visualViewport?.height ?? window.innerHeight;
    const el = target();
    let r = el?.getBoundingClientRect() ?? null;
    if (el && r && r.width) {
      // Цель за границей видимой части панели — прокручиваем к ней один раз за шаг.
      const clip = el.closest('#panel')?.getBoundingClientRect();
      const out = clip ? r.top < clip.top || r.bottom > clip.bottom : r.bottom < 0 || r.top > vh;
      if ((out || step === 'detail') && scrolledFor !== step && el.id !== 'panel') {
        scrolledFor = step;
        el.scrollIntoView({ block: 'start', behavior: 'instant' });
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
    const reserve = panelStep && !desktop ? Math.min(step === 'stock' ? 235 : 175, available * 0.55) : 0;
    bubble.style.width = `${Math.min(desktop ? 340 : 410, (rightEdge - 24) / scale)}px`;
    bubble.style.maxHeight = `${Math.max(60, available - reserve) / scale}px`;
    const rect = bubble.getBoundingClientRect();
    const bw = rect.width;
    const bh = rect.height;
    if (drawer && panelStep && !desktop) {
      // Let the route show above the question without pushing the budget off a short screen.
      const walking = step === 'card' && !compact && sim.residents[c.residentId() ?? -1]?.walking;
      const street = walking ? Math.min(150, Math.max(0, available - bh - 255 * scale)) : 0;
      drawer.style.setProperty(
        '--coach-limit',
        `${Math.floor((available - bh - street) / (Number.parseFloat(getComputedStyle(drawer).zoom) || 1))}px`,
      );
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
      rightEdge,
      vh,
      bw,
      bh,
      safeTop,
      desktop && panelStep && (big || !r)
        ? { left: rightEdge, top: safeTop, width: 0, height: available }
        : big || (panelStep && !desktop)
        ? null
        : r && {
            left: r.left,
            top: r.top,
            width: r.width,
            height: r.height,
          },
    );
    bubble.style.left = `${placement.left / scale}px`;
    // Keep the street visible above the sheet on tall phones.
    const dock = panelStep && drawer && !desktop && !compact;
    const top = dock ? Math.max(safeTop, drawer.getBoundingClientRect().top - bh - 10) : placement.top;
    bubble.style.top = `${top / scale}px`;
    const arrow = bubble.querySelector<HTMLElement>('.coach-arrow');
    if (arrow) {
      arrow.hidden = !placement.arrow;
      if (placement.arrow && r) {
        arrow.dataset.side = placement.arrow;
        arrow.style.left = `${Math.min(Math.max(16, r.left + r.width / 2 - placement.left), bw - 16) / scale}px`;
      }
    }
  };

  if (start === 'speed') message = '';
  if (start === 'card') {
    c.showResident(saved?.residentId);
    if (c.residentId() !== saved?.residentId) start = 'resident';
  }
  if (start === 'stockResult') {
    decision = saved?.decision;
    c.showStock();
  }
  go(start);
  frame();
}
