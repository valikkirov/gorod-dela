// Вкладка «Зал»: картинка зала с мебелью на местах, готовые комплектации и свой дизайн.
// Только отрисовка: покупки идут через публичные методы Simulation.
import {
  canPlace,
  FURNITURE,
  furniture,
  hallSlots,
  presetsOf,
  type HallKind,
  Interior,
  FINISH_SLOTS,
  INTERIOR,
  isAnnexSlot,
  SEASON_SLOTS,
  STYLES,
  styleSet,
  styleName,
  type FurnitureId,
  type StyleId,
} from '../sim/interior';
import { formatMoney } from '../sim/economy';
import { menuItemLabel } from '../sim/cafe';
import type { ResidentKind } from '../sim/residents';
import type { Simulation } from '../sim/simulation';
import cafeRoomUrl from './art/hall3/room.webp';
import { HALL_FRAMES as CAFE_FRAMES, HALL_ROOM as CAFE_ROOM } from './hallFrames';
import bistroRoomUrl from './art/bistro/room.webp';
import { BISTRO_FRAMES, BISTRO_ROOM } from './bistroFrames';
import { HALL_ITEMS } from './hallItems';
import { ANNEX_FRAMES, ANNEX_ROOM } from './annexFrames';
import { daysUntil, VERANDA } from '../sim/calendar';

import { L, tr } from '../sim/i18n';
import { bindShort } from '../sim/heroes';
import { CONTEST, contestOn } from './contest';
import { PLATFORM } from './platform';

/** Конкурс «Новогодний зал»: кнопка и правила одним абзацем */
function contestBlock(): string {
  const where =
    PLATFORM === 'vk'
      ? `<a href="${CONTEST.vk}" target="_blank" rel="noopener">в нашей группе ВК</a>`
      : `<a href="${CONTEST.vk}" target="_blank" rel="noopener">в ВК</a> или <a href="${CONTEST.tg}" target="_blank" rel="noopener">в Telegram</a>`;
  return `<button class="share-hall contest" data-action="contest-hall">🎄 На конкурс «Новогодний зал»</button>
    <p class="hint-line contest-note">${bindShort(`Наряди зал к празднику и нажми кнопку — получится картинка с хэштегом ${CONTEST.tag}. Выложи её в комментарии к посту конкурса ${where} до 21 декабря. Итоги — ${CONTEST.results}: у победителя в зале появится редкий декор, а о его кафе мы напишем пост.`)}</p>`;
}
const money = formatMoney;

// Зал нарисован целиком в одном ракурсе, мебель вырезана из него же (scripts/cut_hall.py):
// каждый кусочек ложится в свои координаты комнаты, поэтому размеры и перспектива совпадают
const ART = import.meta.glob('./art/hall3/*.webp', { eager: true, query: '?url', import: 'default' }) as Record<string, string>;
const BISTRO_ART = import.meta.glob('./art/bistro/*.webp', { eager: true, query: '?url', import: 'default' }) as Record<string, string>;
// Второй зал (scripts/cut_annex.py): пустая комната и вещи на своих местах
const ANNEX_ART = import.meta.glob('./art/annex/*.webp', { eager: true, query: '?url', import: 'default' }) as Record<string, string>;
const annexArt = (id: string): string => ANNEX_ART[`./art/annex/${id}.webp`] ?? '';

// Зал кафе и зал бистро рисуются одинаково, только картинки свои (scripts/cut_bistro.py).
// Какой зал сейчас рисуем — решает точка; переключается в начале hallTab/hallPicker
let kind: HallKind = 'cafe';
let HALL_FRAMES: Record<string, [number, number, number, number]> = CAFE_FRAMES;
let HALL_ROOM = CAFE_ROOM;
let roomUrl = cafeRoomUrl;
function useHall(k: HallKind): void {
  kind = k;
  HALL_FRAMES = k === 'bistro' ? BISTRO_FRAMES : CAFE_FRAMES;
  HALL_ROOM = k === 'bistro' ? BISTRO_ROOM : CAFE_ROOM;
  roomUrl = k === 'bistro' ? bistroRoomUrl : cafeRoomUrl;
}
// Отделка бистро: «bwalls-loft» лежит в art/bistro/walls-loft.webp
const art = (id: string): string =>
  kind === 'bistro' ? (BISTRO_ART[`./art/bistro/${id.replace(/^b(walls|floor)-/, '$1-')}.webp`] ?? '') : ART[`./art/hall3/${id}.webp`];

/** Кнопка «+» пустого места: точка на полу или стене, в пикселях комнаты */
const SLOT_AT: Record<string, { x: number; y: number }> = {
  rug: { x: 420, y: 470 },
  'wall-1': { x: 320, y: 145 },
  'wall-2': { x: 365, y: 85 },
  corner: { x: 300, y: 235 },
  shelf: { x: 425, y: 200 },
  nook: { x: 200, y: 225 },
  window: { x: 140, y: 360 },
  'table-1': { x: 420, y: 395 },
  'small-1': { x: 75, y: 455 },
  'table-2': { x: 300, y: 500 },
  'table-3': { x: 520, y: 500 },
  'table-4': { x: 735, y: 500 },
  feature: { x: 355, y: 125 },
  touch: { x: 460, y: 60 },
  tree: { x: 770, y: 450 },
  garland: { x: 110, y: 200 },
  // Бистро
  'b-wall-l': { x: 255, y: 105 },
  'b-wall-c': { x: 420, y: 70 },
  'b-wall-r': { x: 640, y: 100 },
  'b-corner': { x: 230, y: 260 },
  'b-window': { x: 120, y: 330 },
  'b-center': { x: 440, y: 370 },
  'b-side': { x: 770, y: 430 },
  'b-door': { x: 905, y: 420 },
  'b-front-1': { x: 290, y: 470 },
  'b-front-2': { x: 540, y: 470 },
  'b-tree': { x: 805, y: 300 },
  'b-garland': { x: 107, y: 205 },
};
const SEATED: FurnitureId[] = ['table2', 'table4', 'sofa', 'bar', 'stools', 'commune', 'pair4', 'booth'];

// ——— Стиль зала: стены и пол — слои размером с комнату, вещи — кусочки на своих местах (scripts/pack_hall_style.py,
// scripts/cut_hall_items.py). Отделку и вещи можно сочетать как угодно: все правки сделаны поверх одной комнаты ———

const isFinish = (f: FurnitureId): boolean => /^b?(walls|floor)-/.test(f);

/** Светильники «штриха» висят вместо штатных ламп: те прячет заплатка стены без ламп */
const LIGHTS: FurnitureId[] = ['paperlamp', 'pendants', 'chandelier'];

function finishHtml(layout: Partial<Record<string, FurnitureId>>): string {
  const layers = ['walls', 'floor']
    .map((slot) => layout[slot])
    .filter((f): f is FurnitureId => !!f && !!art(f))
    .map((f) => `<img class="hall-finish" src="${art(f)}" alt="">`);
  if (layout.touch && LIGHTS.includes(layout.touch)) {
    const walls = layout.walls?.replace('walls-', '') ?? 'default';
    const patch = art(`nolamp-${walls}`) ?? art('nolamp-default');
    layers.push(`<img class="hall-finish" src="${patch}" alt="">`);
  }
  return layers.join('');
}

/**
 * «Гирлянда дружбы» (invite.ts): висит над левой частью задней стены, фонарик за каждого друга.
 * Картинки friends-1…5 — та же гирлянда, обрезанная после n-го фонарика (art-src/v2/hall/friends-garland.png)
 */
const FRIENDS_AT = { x: 178, y: 20, w: 290 };
/** Ширина картинок friends-1…5 в пикселях: доля от полной гирлянды */
const FRIENDS_W = [129, 242, 353, 465, 580];
function friendsHtml(n: number): string {
  if (n <= 0) return '';
  const k = Math.min(FRIENDS_W.length, n);
  const src = ART[`./art/hall3/friends-${k}.webp`];
  const share = FRIENDS_W[k - 1] / FRIENDS_W[FRIENDS_W.length - 1];
  return `<img class="hall-piece hall-friends" src="${src}" alt="${L('Гирлянда дружбы')}"
    style="left:${pct(FRIENDS_AT.x, HALL_ROOM.w)};top:${pct(FRIENDS_AT.y, HALL_ROOM.h)};width:${pct(FRIENDS_AT.w * share, HALL_ROOM.w)};z-index:4">`;
}

/** Висят над залом — поверх стены и вещей на стене; остальное стоит на полу и сортируется по глубине */
const HANGING: FurnitureId[] = ['neon', 'rack', 'mirror', 'samovar', 'pendants', 'paperlamp', 'chandelier', 'garland'];

/** Где вещь висит на особой отделке: на стене с панелями неон — внутри средней панели, не поверх молдинга */
const ON_WALLS: Partial<Record<string, Partial<Record<FurnitureId, [number, number, number, number]>>>> = {
  'walls-classic': { neon: [322, 60, 84, 54] },
};

function itemHtml(slot: string, f: FurnitureId, sel: boolean, live: boolean, walls?: FurnitureId): string {
  const fr = (walls && ON_WALLS[walls]?.[f]) ?? HALL_ITEMS[f];
  if (!fr) return '';
  const [x, y, w, h] = fr;
  // Светильники висят под потолком перед стеной и шкафом; вещи на стене — за мебелью
  const z = LIGHTS.includes(f) ? 900 : HANGING.includes(f) ? 3 : 10 + y + h;
  const act = live ? ` data-action="hall-slot" data-item="${slot}"` : '';
  return `<img class="hall-piece${sel ? ' selected' : ''}" src="${art(`item-${f}`)}" alt="${live ? furniture(f).name : ''}"${act}
    style="left:${pct(x, HALL_ROOM.w)};top:${pct(y, HALL_ROOM.h)};width:${pct(w, HALL_ROOM.w)};z-index:${z}">`;
}

/** Акцент на стене висит там же, где картина и часы: пока он есть, их не видно (уют они дают по-прежнему) */
const coveredByFeature = (layout: Partial<Record<string, FurnitureId>>, slot: string): boolean =>
  !!layout.feature && (slot === 'wall-1' || slot === 'wall-2');

/** Где на картинке видно отделку: кусок стены и пола для образца в списке */
const SWATCH_AT = { walls: { x: 205, y: 200 }, floor: { x: 470, y: 470 } };
const BISTRO_SWATCH_AT = { walls: { x: 761, y: 140 }, floor: { x: 470, y: 520 } };
const SWATCH_SPAN = 80;

/** Картинка вещи для списка; у отделки — кусок стены или пола, у вещей стиля — сама вещь */
function swatch(id: FurnitureId): string {
  if (isFinish(id)) {
    const at = (kind === 'bistro' ? BISTRO_SWATCH_AT : SWATCH_AT)[/^b?walls-/.test(id) ? 'walls' : 'floor'];
    const k = 44 / SWATCH_SPAN;
    const pos = `${-(at.x - SWATCH_SPAN / 2) * k}px ${-(at.y - SWATCH_SPAN / 2) * k}px`;
    // Базовая отделка бистро нарисована в самой комнате — образец из неё
    const src = art(id) || (kind === 'bistro' ? roomUrl : '');
    return `<span class="swatch" style="background:url(${src}) ${pos}/${HALL_ROOM.w * k}px auto no-repeat #efe7da"></span>`;
  }
  // Отдельные вещи (ёлка, гирлянда): картинка из зала кафе — и в бистро тоже (там они кусок комнаты, для значка не годятся).
  // art() в бистро ищет только свои кадры, поэтому берём из hall3 напрямую
  if (HALL_ITEMS[id]) {
    const src = ART[`./art/hall3/thumb-${id}.webp`] || ART[`./art/hall3/item-${id}.webp`] || thumb(id);
    return `<span class="swatch icon"><img src="${src}" alt=""></span>`;
  }
  return `<img src="${thumb(id)}" alt="">`;
}

/** Картинка вещи для списка: вырезанная отдельно, целиком (scripts/cut_hall.py, THUMBS); иначе — первый кусок с ней */
function thumb(id: FurnitureId): string {
  const own = art(`thumb-${id}`);
  if (own) return own;
  const key = Object.keys(HALL_FRAMES).find((k) => k.endsWith(`-${id}`));
  return key ? art(key) : '';
}

const SLOT_TITLE: Record<string, string> = {
  get rug() { return L('Пол в\u00a0центре'); },
  get 'wall-1'() { return L('Стена над диваном'); },
  get 'wall-2'() { return L('Стена повыше'); },
  get corner() { return L('У\u00a0стены слева'); },
  get shelf() { return L('У\u00a0стены справа'); },
  get nook() { return L('Угол у\u00a0окна'); },
  get window() { return L('Под окном'); },
  get 'small-1'() { return L('Угол у\u00a0входа в\u00a0зал'); },
  get 'table-1'() { return L('Стол у\u00a0стойки'); },
  get 'table-2'() { return L('Стол слева'); },
  get 'table-3'() { return L('Стол в\u00a0центре'); },
  get 'table-4'() { return L('Стол у\u00a0витрины'); },
  get walls() { return L('Стены'); },
  get floor() { return L('Пол'); },
  get feature() { return L('Акцент на\u00a0стене'); },
  get touch() { return L('Деталь'); },
  get tree() { return L('Угол у\u00a0двери'); },
  get garland() { return L('Окно'); },
  get 'b-tree'() { return L('Угол у\u00a0двери'); },
  get 'b-garland'() { return L('Окно'); },
  get 'b-wall-l'() { return L('Стена слева'); },
  get 'b-wall-c'() { return L('Над раздачей'); },
  get 'b-wall-r'() { return L('Стена справа'); },
  get 'b-corner'() { return L('Угол у\u00a0раздачи'); },
  get 'b-window'() { return L('Под окном'); },
  get 'b-center'() { return L('Центр зала'); },
  get 'b-side'() { return L('У\u00a0правой стены'); },
  get 'b-door'() { return L('У\u00a0двери'); },
  get 'b-front-1'() { return L('Столик слева'); },
  get 'b-front-2'() { return L('Столик справа'); },
};

const LIKE_LABEL: Record<ResidentKind, string> = {
  get office() { return L('офисным'); },
  get student() { return L('студентам'); },
  get pensioner() { return L('пенсионерам'); },
  get shopkeeper() { return L('продавцам'); },
  get remote() { return L('фрилансерам'); },
  get youth() { return L('молодёжи'); },
  get nightworker() { return L('ночной смене'); },
  get passenger() { return L('пассажирам'); },
  get visitor() { return L('гостям района'); },
};

function pct(v: number, of: number): string {
  return `${((v / of) * 100).toFixed(2)}%`;
}

function facts(seats: number, cozy: number): string {
  const parts: string[] = [];
  if (seats) parts.push(tr`${seats} мест${seats === 1 ? L('о') : seats < 5 ? L('а') : ''}`);
  if (cozy) parts.push(tr`уют +${cozy}`);
  return parts.join(' · ') || L('для вида');
}

/** Насколько зал полон: гости рисуются вместе с мебелью, одним уровнем на весь зал */
function fullness(sim: Simulation): '' | 'half' | 'full' {
  const seats = sim.cafe.interior.seats;
  const now = sim.seated();
  if (!seats || !now) return '';
  return now * 2 <= seats ? 'half' : 'full';
}

function pieceHtml(slot: string, f: FurnitureId, state: string, rug: boolean, sel: boolean, live = true): string {
  const base = `${slot}-${f}`;
  const withState = state && SEATED.includes(f) && HALL_FRAMES[`${base}-${state}`] ? `${base}-${state}` : base;
  const name = rug && HALL_FRAMES[`${withState}~rug`] ? `${withState}~rug` : withState;
  const frame = HALL_FRAMES[name];
  if (!frame) return '';
  const [x, y, w, h] = frame;
  // Слой: коврик внизу, стены за мебелью, остальное — чем ниже на полу, тем ближе
  const z = slot === 'rug' ? 1 : slot.startsWith('wall') || slot.startsWith('b-wall') ? 2 : 10 + y + h;
  const style = `left:${pct(x, HALL_ROOM.w)};top:${pct(y, HALL_ROOM.h)};width:${pct(w, HALL_ROOM.w)};z-index:${z}`;
  const act = live ? ` data-action="hall-slot" data-item="${slot}"` : '';
  return `<img class="hall-piece${sel ? ' selected' : ''}" src="${art(name)}" alt="${live ? furniture(f).name : ''}"${act} style="${style}">`;
}

/** Доска с меню на стене: настоящие позиции и цены игрока поверх нарисованной доски */
const BOARD = { x: 470, y: 60, w: 218, h: 106 };
const esc = (t: string): string => t.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

function menuBoard(sim: Simulation | null): string {
  const items = sim ? sim.cafe.menu : [];
  const rows = items.map((m) => `<li><span>${esc(menuItemLabel(m))}</span><b>${money(m.price)}</b></li>`).join('');
  const style = `left:${pct(BOARD.x, HALL_ROOM.w)};top:${pct(BOARD.y, HALL_ROOM.h)};width:${pct(BOARD.w, HALL_ROOM.w)};height:${pct(BOARD.h, HALL_ROOM.h)}`;
  return tr`<div class="hall-board" style="${style}" aria-label="Меню на доске"><ul>${rows}</ul></div>`;
}

/** Доска бизнес-ланча бистро (вещь «menuboard» на месте b-wall-r): меловая часть доски, пиксели комнаты */
const BISTRO_BOARD = { x: 530, y: 53, w: 229, h: 92 };

/** Доска бистро: сверху бизнес-ланч крупно, ниже — остальное меню (обеды первыми) */
function bistroBoard(sim: Simulation): string {
  const menu = sim.cafe.menu;
  const lunch = menu.find((m) => m.id === 'lunch');
  const rest = menu.filter((m) => m !== lunch).sort((a, b) => Number(b.kind === 'lunch') - Number(a.kind === 'lunch'))
    .slice(0, 6);
  const head = `<p class="board-head"><span>${esc(lunch ? menuItemLabel(lunch) : L('Меню'))}</span>${lunch ? `<b>${money(lunch.price)}</b>` : ''}</p>`;
  const rows = rest.map((m) => `<li><span>${esc(menuItemLabel(m))}</span><b>${money(m.price)}</b></li>`).join('');
  const b = BISTRO_BOARD;
  const style = `left:${pct(b.x, HALL_ROOM.w)};top:${pct(b.y, HALL_ROOM.h)};width:${pct(b.w, HALL_ROOM.w)};height:${pct(b.h, HALL_ROOM.h)}`;
  return tr`<div class="hall-board bistro" style="${style}" aria-label="Меню на доске">${head}<ul>${rows}</ul></div>`;
}

/** Бариста за стойкой — отдельный слой размером с комнату (scripts/cut_hall.py): только когда он на смене */
const baristaLayer = () => tr`<img class="hall-barista" src="${art('barista')}" alt="Бариста за стойкой">`;

/** Миниатюра комплектации: тот же зал из тех же кусков, без кнопок и гостей */
function miniHall(layout: Partial<Record<string, FurnitureId>>): string {
  const rug = layout.rug === 'rug';
  const things = hallSlots(kind).map(({ id }) => {
    const f = layout[id];
    if (isAnnexSlot(id) || coveredByFeature(layout, id)) return '';
    return f ? pieceHtml(id, f, '', rug, false, false) || itemHtml(id, f, false, false, layout.walls) : '';
  }).join('');
  return `<div class="hall mini" style="background-image:url(${roomUrl})" aria-hidden="true">${finishHtml(layout)}${kind === 'cafe' ? menuBoard(null) : ''}${things}</div>`;
}

/** Вкладка целиком; selected — выбранное место для своего дизайна */
export function hallTab(sim: Simulation, selected: string | null): string {
  const hall = sim.cafe.interior;
  useHall(hall.kind);
  const layout = hall.layout;
  const state = fullness(sim);
  const rug = layout.rug === 'rug';
  const things = hallSlots(kind).map(({ id }) => {
    const f = layout[id];
    const sel = selected === id;
    if (isAnnexSlot(id) || coveredByFeature(layout, id)) return '';
    if (f) return pieceHtml(id, f, state, rug, sel) || itemHtml(id, f, sel, true, layout.walls);
    const p = SLOT_AT[id];
    if (!p || (SEASON_SLOTS.includes(id) && !sim.holiday)) return '';
    return `<button class="hall-slot empty${sel ? ' selected' : ''}" data-action="hall-slot" data-item="${id}" aria-label="${SLOT_TITLE[id]}"
        style="left:${pct(p.x, HALL_ROOM.w)};top:${pct(p.y, HALL_ROOM.h)};z-index:2000">+</button>`;
  }).join('');

  const seatsNow = sim.seated();
  const today = sim.cafe.today.noSeat ?? 0;
  const stats = tr`<div class="kpis">
      <div><small>Мест</small><b>${hall.seats}</b></div>
      <div><small>Уют</small><b>${hall.cozy} из ${INTERIOR.cozyFull}</b></div>
      <div><small>Сидят сейчас</small><b>${seatsNow}</b></div>
    </div>
    <p class="hint-line">${
      today
        ? tr`Сегодня ${today} ${today === 1 ? L('гостю') : L('гостям')} не хватило места — взяли с собой.`
        : tr`Места ограничивают, сколько гостей сидит сразу. Уют: гости чаще заходят посидеть, заказывают ещё, советуют кафе знакомым и быстрее становятся постоянными.`
    }</p>`;

  const presets = presetsOf(kind).map((p) => {
    const probe = new Interior(() => kind);
    probe.load(p.layout);
    const on = hall.matches(p.id);
    const cost = hall.presetCost(p.id);
    const label = on ? L('Стоит сейчас') : cost >= 0 ? tr`Поставить за ${money(cost)}` : tr`Поставить, вернётся ${money(-cost)}`;
    return `<li class="preset${on ? ' on' : ''}">
      ${miniHall(p.layout)}
      <div class="row"><b class="grow">${p.name}</b><span class="badge">${facts(probe.seats, probe.cozy)}</span></div>
      <small>${p.hint}</small>
      <button class="small" data-action="hall-preset" data-item="${p.id}" ${on || sim.cash < cost ? 'disabled' : ''}>${
        !on && sim.cash < cost ? tr`Не хватает денег` : label
      }</button>
    </li>`;
  }).join('');

  const design = tr`<small>Нажми на место в зале — пустое (+) или занятое, — чтобы поставить, заменить или продать вещь.</small>`;

  const styleBlock = hall.styled ? styleSection(sim) : '';

  return tr`
    <div class="hall" style="background-image:url(${roomUrl})">${
      finishHtml(layout) +
      friendsHtml(hall.friends) +
      (kind === 'cafe' ? `${menuBoard(sim)}${sim.cafe.baristas > 0 ? baristaLayer() : ''}` : layout['b-wall-r'] === 'menuboard' ? bistroBoard(sim) : '')
    }${things}</div>
    <button class="share-hall" data-action="share-hall">📸 Показать свой зал</button>
    ${contestOn() ? contestBlock() : ''}
    ${annexBlock(sim, selected)}
    ${verandaBlock(sim)}
    ${stats}
    ${styleBlock}
    <h4>Готовые комплектации</h4>
    <small>Выбрал — поставил. Лишнее продаётся за полцены, совпадающее остаётся.</small>
    <ul class="menu presets">${presets}</ul>
    ${sim.holiday ? tr`<h4>Новогодний декор 🎄</h4><p class="hint-line">До 12 января: ёлка и гирлянда — уют, а в праздники в такой зал чаще заходят посидеть. Нажми на место в зале — у двери или на окне.</p>` : ''}
    <h4>Свой дизайн</h4>
    <div class="row wrap">${hall.styleSlots.map(
      (slot) => `<button class="small secondary${selected === slot ? ' on' : ''}" data-action="hall-slot" data-item="${slot}">${SLOT_TITLE[slot]}</button>`,
    ).join('')}</div>
    ${design}`;
}

const ANNEX_TITLE: Record<string, string> = {
  get 'x-sofa'() { return L('Диван у\u00a0стены'); },
  get 'x-shelf'() { return L('Шкаф у\u00a0стены'); },
  get 'x-plant'() { return L('Угол у\u00a0прохода'); },
  get 'x-bar'() { return L('Под окном'); },
  get 'x-table-4'() { return L('Стол слева'); },
  get 'x-table-2'() { return L('Стол справа'); },
  get 'xb-palm'() { return L('Угол у\u00a0прохода'); },
  get 'xb-tv'() { return L('Стена'); },
  get 'xb-booth'() { return L('Кабинка у\u00a0стены'); },
  get 'xb-center'() { return L('Центр зала'); },
  get 'xb-front'() { return L('Столик слева'); },
  get 'xb-window'() { return L('Под окном'); },
};

/** Летняя веранда: купить в любой сезон, работает в июне — августе без дождя */
function verandaBlock(sim: Simulation): string {
  if (sim.veranda) {
    const state = sim.verandaOpen
      ? tr`открыта: +${VERANDA.seats} мест, посидеть хочется чаще`
      : sim.holiday
        ? L('сложена на\u00a0новогодние праздники')
        : sim.season === 'summer'
          ? L('сегодня дождь\u00a0— сложена')
        : tr`сложена до\u00a0лета (через ${daysUntil(sim.today, 'summer')}\u00a0дн.)`;
    return tr`<div class="annex-offer"><b>☀️ Летняя веранда</b> <small>${state}</small></div>`;
  }
  const short = sim.cash < VERANDA.cost;
  return tr`<div class="annex-offer"><b>☀️ Летняя веранда</b>
    <small>Столики на\u00a0улице с\u00a0июня по\u00a0август: +${VERANDA.seats} мест, и\u00a0посидеть хочется чаще. В\u00a0дождь и\u00a0не\u00a0летом сложена.</small>
    <button class="small" data-action="veranda-buy" ${short ? 'disabled' : ''}>${short ? tr`Не хватает ${money(VERANDA.cost - sim.cash)}` : tr`Поставить за ${money(VERANDA.cost)}`}</button></div>`;
}

/** Второй зал: присоединённое помещение (slot.ts). Держишь помещение — предложение его присоединить */
function annexBlock(sim: Simulation, selected: string | null): string {
  const cost = sim.annexCost;
  if (cost !== null) {
    const short = sim.cash < cost;
    return tr`<div class="annex-offer"><b>Второй зал</b>
      <small>Помещение, которое ты держишь, можно присоединить: проход, ремонт и шесть мест под мебель. Аренда та же, что платишь сейчас.</small>
      <button class="small" data-action="annex-open" ${short ? 'disabled' : ''}>${short ? tr`Не хватает ${money(cost - sim.cash)}` : tr`Присоединить за ${money(cost)}`}</button></div>`;
  }
  if (!sim.annexed) return '';
  const layout = sim.cafe.interior.layout;
  const room = ANNEX_ROOM;
  const things = hallSlots(kind)
    .filter(({ id }) => isAnnexSlot(id))
    .map(({ id, accepts }) => {
      const f = layout[id];
      const sel = selected === id;
      const frame = ANNEX_FRAMES[`${id}-${accepts[0]}`];
      if (!frame) return '';
      const [x, y, w, h] = frame;
      if (f) {
        const style = `left:${pct(x, room.w)};top:${pct(y, room.h)};width:${pct(w, room.w)};z-index:${10 + y + h}`;
        return `<img class="hall-piece${sel ? ' selected' : ''}" src="${annexArt(`${id}-${f}`)}" alt="${furniture(f).name}" data-action="hall-slot" data-item="${id}" style="${style}">`;
      }
      return `<button class="hall-slot empty${sel ? ' selected' : ''}" data-action="hall-slot" data-item="${id}" aria-label="${ANNEX_TITLE[id]}"
        style="left:${pct(x + w / 2, room.w)};top:${pct(y + h * 0.6, room.h)};z-index:2000">+</button>`;
    })
    .join('');
  return tr`<h4>Второй зал</h4>
    <div class="hall" style="background-image:url(${annexArt(`${kind}-room`)})">${things}</div>
    <small>Аренда ${money(sim.slot?.hold ?? 0)} в\u00a0день входит в\u00a0аренду точки. Закрыть второй зал\u00a0— отпустить помещение на\u00a0обзоре, мебель продастся за\u00a0полцены.</small>`;
}

/** Выбор вещи для места в зале — в окне поверх экрана: длинный список не уезжает вниз панели */
export function hallPicker(sim: Simulation, selected: string): { title: string; body: string } {
  useHall(sim.cafe.interior.kind);
  const layout = sim.cafe.interior.layout;
  const cur = layout[selected];
  const options = FURNITURE.filter((f) => canPlace(selected, f.id, kind))
    .map((f) => {
      const net = f.cost - (cur ? Interior.refund(cur) : 0);
      const here = cur === f.id;
      const likes = f.likes.length
        ? tr` · нравится ${f.likes.map((k) => LIKE_LABEL[k]).join(L(' и\u00a0'))}`
        : f.style
          ? tr` · стиль «${styleName(f.style, kind)}»`
          : '';
      return `<li class="furniture${here ? ' on' : ''}">
          ${swatch(f.id)}
          <div class="grow"><b>${f.name}</b><small>${facts(f.seats, f.cozy)}${likes}</small></div>
          ${
            here
              ? L('<span class="badge on">стоит</span>')
              : `<button class="small" data-action="hall-place" data-item="${selected}:${f.id}" ${sim.cash < net ? 'disabled' : ''}>${money(f.cost)}</button>`
          }
        </li>`;
    })
    .join('');
  const finish = FINISH_SLOTS.includes(selected);
  const body = `${
    cur && !finish ? tr`<button class="small secondary" data-action="hall-sell" data-item="${selected}">Продать за ${money(Interior.refund(cur))}</button>` : ''
  }
      ${cur ? tr`<small>Замена: старая вещь продаётся за полцены.</small>` : ''}
      <ul class="menu furniture-list">${options}</ul>`;
  return { title: SLOT_TITLE[selected] ?? ANNEX_TITLE[selected], body };
}

const AUDIENCE_LABEL: Record<StyleId, string> = {
  get home() { return L('всем понемногу'); },
  get loft() { return L('молодёжи, фрилансерам и\u00a0студентам'); },
  get scandi() { return L('офисным и\u00a0фрилансерам'); },
  get classic() { return L('пенсионерам и\u00a0гостям района'); },
};

/** Стиль зала: какой сейчас, сколько элементов у каждого, кому нравится и сколько таких вокруг */
function styleSection(sim: Simulation): string {
  const hall = sim.cafe.interior;
  const now = hall.style;
  const nowName = now ? styleName(now, kind) : '';
  const total = hall.styleSlots.length;
  const head = now
    ? tr`<p class="hint-line">Стиль зала: <b>${nowName}</b> — нравится ${AUDIENCE_LABEL[now]}. Они чаще замечают кафе, садятся в зале и советуют его своим.</p>`
    : kind === 'bistro'
      ? tr`<p class="hint-line">Стиля пока нет. В бистро стиль — это стены и пол одного стиля. Своя аудитория чаще замечает бистро, садится в зале и советует его своим.</p>`
      : tr`<p class="hint-line">Стиля пока нет. Стиль засчитывается с ${INTERIOR.styleNeed} из 4: стены, пол и две фирменные вещи. Своя аудитория чаще замечает кафе, садится в зале и советует его своим. Смешанный зал тоже работает, но слабее: каждая вещь нравится своим понемногу.</p>`;
  const cards = STYLES.map((st) => {
    const n = hall.styleCount(st.id);
    const full = n === total;
    const cost = hall.styleCost(st.id);
    const items = Object.values(styleSet(st.id, kind)).map((f) => swatch(f!)).join('');
    const who = st.audience === 'all' ? tr`всем понемногу` : tr`${AUDIENCE_LABEL[st.id]} · вокруг таких ${sim.styleAudience(st.id)}`;
    return tr`<li class="style-card${now === st.id ? ' on' : ''}">
      <div class="row"><b class="grow">${styleName(st.id, kind)}</b><span class="badge${now === st.id ? ' on' : ''}">${n} из ${total}</span></div>
      <div class="swatches">${items}</div>
      <small>Нравится ${who}</small>
      <button class="small" data-action="hall-style" data-item="${st.id}" ${full || sim.cash < cost ? 'disabled' : ''}>${
        full ? L('Собран') : sim.cash < cost ? L('Не хватает денег') : tr`Собрать за ${money(cost)}`
      }</button>
    </li>`;
  }).join('');
  return tr`<h4>Стиль зала</h4>${head}<ul class="menu styles">${cards}</ul>`;
}
