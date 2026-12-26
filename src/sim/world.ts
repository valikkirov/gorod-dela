import { L } from './i18n';
// Карта района: деловая улица Кленовая (сверху вниз) и жилая Садовая (поперёк), Т-образный перекрёсток.
// Координаты в «пикселях мира». Иерархия территорий из GDD (улица → район → город) — поле territoryId.

export interface Point {
  x: number;
  y: number;
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export type PlaceKind = 'home' | 'office' | 'shop' | 'cafe' | 'metro' | 'park' | 'bus' | 'school' | 'vacant';
export type Side = 'left' | 'right' | 'center';

/** Вход в здание: дверь на фасаде и точка на тротуаре напротив неё */
export interface Entrance {
  door: Point;
  front: Point;
  /** Повороты от тротуара к двери, если дверь не напротив тротуара (дома южной стороны Садовой) */
  via?: Point[];
}

export interface Place {
  id: string;
  kind: PlaceKind;
  name: string;
  territoryId: string;
  side: Side;
  /** Видимая часть здания: от верха (y) до основания фасада (y + h) */
  rect: Rect;
  /** Главный вход: житель «исчезает» внутри здания, дойдя до двери */
  door: Point;
  /** Точка на тротуаре напротив главной двери: отсюда считается крюк и здесь замечают витрину */
  front: Point;
  /** Повороты от тротуара к главной двери (см. Entrance.via) */
  via?: Point[];
  /** Другие входы (у метро два выхода, у сквера два входа). Главный — первый */
  entrances?: Entrance[];
  /** Жители внутри не видны (здание), в сквере — видны */
  indoor: boolean;
  /** Здание только рисуется и открывает карточку — жители туда не ходят */
  decor?: boolean;
  /** Закрыто: выход метро на Садовую, пока не откроем */
  closed?: boolean;
}

export const WORLD = { width: 1440, height: 1560 } as const;

/**
 * Сетка 40 × 40, сдвинутая на 20 по x.
 * Кленовая идёт сверху вниз: дорога x 300–420, тротуары 260–300 и 420–460, здания 20–260 и 460–700.
 * Садовая идёт поперёк по всей ширине: тротуар 1040–1080, дорога 1080–1200, тротуар 1200–1240.
 * Перекрёсток x 300–420, y 1080–1200; переходы — продолжение тротуаров через дорогу.
 * Вид 3/4: у всех зданий крыша сверху, фасад снизу. Дома южной стороны Садовой стоят крышей к тротуару,
 * двери на их фасадах — со двора: к ним ведут проходы между домами (40 px, по сетке).
 */
export const GRID = { size: 40, offsetX: 20 } as const;
/** Кленовая: проезжая часть до перекрёстка */
export const ROAD = { left: 300, right: 420, top: 0, bottom: 1080 } as const;
/** Садовая: проезжая часть во всю ширину карты */
export const SADOVAYA = { top: 1080, bottom: 1200 } as const;
export const SIDEWALK = { leftX: 280, rightX: 440, width: 40, minY: 112, maxY: 1060 } as const;
/** Тротуары Садовой: северный и южный (середина полосы) */
export const SAD_SIDEWALK = { northY: 1060, southY: 1220 } as const;
export const ROAD_CENTER_X = (ROAD.left + ROAD.right) / 2;
/** Переход посреди Кленовой, между кафе и «Продуктами»: ряд клеток */
export const CROSSWALK_Y = 520;
/** Сквер на углу двух улиц */
export const SQUARE: Rect = { x: 460, y: 760, w: 400, h: 280 };

/**
 * Большой сквер за домами правой стороны: дорожка кольцом вокруг пруда и аттракционов.
 * Клетки дорожек (левый верхний угол клетки 40 × 40): ряды y 280 и 600 от x 740 до 1340,
 * столбцы x 740 (до 720 — к входу с Кленовой) и 1340, проход x 860 от кольца вниз к Садовой.
 */
export const BIG_PARK = {
  rect: { x: 700, y: 14, w: 740, h: 828 } as Rect,
  rows: [
    { y: 280, x0: 740, x1: 1340 },
    { y: 600, x0: 740, x1: 1340 },
    // Вход с Кленовой: от прохода между Домом 3 и маленьким сквером
    { y: 720, x0: 700, x1: 740 },
  ],
  cols: [
    { x: 740, y0: 280, y1: 720 },
    { x: 1340, y0: 280, y1: 600 },
    // Проход к Садовой между маленьким сквером и Домом 4
    { x: 860, y0: 600, y1: 840 },
  ],
} as const;

/** Кольцо дорожки по середине клеток, по часовой стрелке. Жители гуляют от точки к точке */
export const PARK_LOOP: Point[] = [
  { x: 760, y: 300 },
  { x: 900, y: 300 },
  { x: 1060, y: 300 },
  { x: 1210, y: 300 },
  { x: 1360, y: 300 },
  { x: 1360, y: 460 },
  { x: 1360, y: 620 },
  { x: 1210, y: 620 },
  { x: 1060, y: 620 },
  { x: 880, y: 620 },
  { x: 760, y: 620 },
  { x: 760, y: 460 },
];

/** Точки кольца, к которым выходят входы: с Садовой (проход x 860) и с Кленовой (столбец x 740) */
export const PARK_GATES = { sadovaya: 9, klenovaya: 10 } as const;

/** Путь по кольцу от точки i до точки j (без i), короткой стороной */
export function loopPath(i: number, j: number): Point[] {
  const n = PARK_LOOP.length;
  const fwd = (j - i + n) % n;
  const step = fwd <= n - fwd ? 1 : -1;
  const out: Point[] = [];
  for (let k = i; k !== j; ) {
    k = (k + step + n) % n;
    out.push({ ...PARK_LOOP[k] });
  }
  return out;
}

/** Ближайшая к точке вершина кольца */
export function nearestLoop(p: Point): number {
  let best = 0;
  let bestD = Infinity;
  PARK_LOOP.forEach((q, i) => {
    const d = Math.abs(q.x - p.x) + Math.abs(q.y - p.y);
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  });
  return best;
}

/** Большой сквер: два входа — с Садовой через проход и с Кленовой между Домом 3 и маленьким сквером */
function bigPark(name: string, territoryId: string): Place {
  const fromSadovaya: Entrance = {
    door: { ...PARK_LOOP[PARK_GATES.sadovaya] },
    front: { x: 880, y: 1060 },
    via: [{ x: 880, y: 860 }],
  };
  const fromKlenovaya: Entrance = {
    door: { ...PARK_LOOP[PARK_GATES.klenovaya] },
    front: { x: 440, y: 740 },
    via: [{ x: 720, y: 740 }, { x: 760, y: 740 }],
  };
  return {
    id: 'bigpark',
    kind: 'park',
    name,
    territoryId,
    side: 'center',
    rect: BIG_PARK.rect,
    door: fromSadovaya.door,
    front: fromSadovaya.front,
    entrances: [fromSadovaya, fromKlenovaya],
    indoor: false,
  };
}

export function sidewalkX(side: 'left' | 'right'): number {
  return side === 'left' ? SIDEWALK.leftX : SIDEWALK.rightX;
}

const KLENOVAYA = 'street-1';
const SADOVAYA_ID = 'street-2';

/** Где житель стоит у двери: чуть ниже основания, на полосе перед фасадом */
const DOOR_OFFSET = 14;

/** Здание на Кленовой: фасад смотрит вниз, вход — с бокового тротуара */
function building(
  id: string,
  kind: PlaceKind,
  name: string,
  side: 'left' | 'right',
  top: number,
  base: number,
  doorX: number,
  territoryId = KLENOVAYA,
): Place {
  const x = side === 'left' ? 20 : 460;
  const door = { x: x + doorX, y: base + DOOR_OFFSET };
  return {
    id,
    kind,
    name,
    territoryId,
    side,
    rect: { x, y: top, w: 240, h: base - top },
    door,
    front: { x: sidewalkX(side), y: door.y },
    indoor: true,
  };
}

/** Здание на северной стороне Садовой: фасад вниз, к улице */
function sadovaya(id: string, kind: PlaceKind, name: string, x: number, w: number, h: number, doorX: number, territoryId = SADOVAYA_ID): Place {
  const door = { x: x + doorX, y: 1040 + DOOR_OFFSET };
  return {
    id,
    kind,
    name,
    territoryId,
    side: 'center',
    rect: { x, y: 1040 - h, w, h },
    door,
    front: { x: door.x, y: SAD_SIDEWALK.northY },
    indoor: true,
  };
}

/** Южная сторона Садовой: крыши вдоль тротуара */
export const SAD_SOUTH = { top: 1240, yardBottom: 1440, right: 1340 } as const;

/**
 * Здание на южной стороне Садовой. Стоит крышей к улице, как все дома, фасад и дверь — внизу, во дворе.
 * passX — середина прохода между домами: из него житель сворачивает с тротуара во двор и идёт к двери.
 */
function sadovayaSouth(
  id: string,
  kind: PlaceKind,
  name: string,
  x: number,
  w: number,
  h: number,
  doorX: number,
  passX: number,
  territoryId = SADOVAYA_ID,
): Place {
  const base = SAD_SOUTH.top + h;
  const door = { x: x + doorX, y: base + DOOR_OFFSET };
  return {
    id,
    kind,
    name,
    territoryId,
    side: 'center',
    rect: { x, y: SAD_SOUTH.top, w, h },
    door,
    front: { x: passX, y: SAD_SIDEWALK.southY },
    via: [{ x: passX, y: door.y }],
    indoor: true,
  };
}

export const PLACES: Place[] = [
  {
    id: 'metro',
    kind: 'metro',
    name: 'Метро «Кленовая»',
    territoryId: KLENOVAYA,
    side: 'center',
    rect: { x: 280, y: 10, w: 160, h: 78 },
    door: { x: ROAD_CENTER_X, y: 96 },
    front: { x: ROAD_CENTER_X, y: SIDEWALK.minY },
    // Одна станция, два выхода. Выход на Садовую пока закрыт: он заметно забирает поток у Кленовой,
    // откроем его вместе с балансом форматов (этап A). Чтобы открыть — добавить второй вход:
    // { door: place('metro-2').door, front: place('metro-2').front, via: place('metro-2').via }
    entrances: [{ door: { x: ROAD_CENTER_X, y: 96 }, front: { x: ROAD_CENTER_X, y: SIDEWALK.minY } }],
    indoor: true,
  },
  {
    // Киоск у выхода из метро — второе помещение под бизнес
    id: 'kiosk',
    kind: 'cafe',
    name: 'Киоск у метро',
    territoryId: KLENOVAYA,
    side: 'left',
    rect: { x: 140, y: 4, w: 120, h: 72 },
    door: { x: 238, y: 90 },
    front: { x: SIDEWALK.leftX, y: 90 },
    indoor: true,
  },
  building('home-1', 'home', 'Дом 1', 'left', 100, 268, 204),
  building('cafe', 'cafe', 'Твоё кафе', 'left', 308, 496, 204),
  building('home-2', 'home', 'Дом 2', 'left', 536, 704, 204),
  building('office-north', 'office', 'Офис «Север»', 'left', 744, 952, 193),
  building('office-bc', 'office', 'Бизнес-центр', 'right', 100, 348, 58),
  building('shop', 'shop', 'Продукты', 'right', 388, 526, 32),
  building('home-3', 'home', 'Дом 3', 'right', 566, 734, 36),
  {
    // Остановка автобуса у сквера: сюда пересаживаются с метро
    id: 'bus',
    kind: 'bus',
    name: 'Остановка',
    territoryId: KLENOVAYA,
    side: 'center',
    rect: { x: 466, y: 976, w: 108, h: 64 },
    door: { x: 520, y: 1026 },
    front: { x: SIDEWALK.rightX, y: 1016 },
    indoor: true,
  },
  {
    id: 'park',
    kind: 'park',
    name: 'Сквер',
    territoryId: SADOVAYA_ID,
    side: 'center',
    rect: SQUARE,
    door: { x: SQUARE.x + 24, y: 900 },
    front: { x: SIDEWALK.rightX, y: 900 },
    // Сквер выходит на обе улицы
    entrances: [
      { door: { x: SQUARE.x + 24, y: 900 }, front: { x: SIDEWALK.rightX, y: 900 } },
      { door: { x: 680, y: 1030 }, front: { x: 680, y: SAD_SIDEWALK.northY } },
    ],
    indoor: false,
  },
  bigPark('Большой сквер', SADOVAYA_ID),
  // Садовая, северная сторона
  sadovaya('home-4', 'home', 'Дом 4', 900, 240, 168, 117),
  sadovaya('home-5', 'home', 'Дом 5', 1180, 240, 168, 120),
  // Садовая, южная сторона: школа, второй выход метро, помещение, дома. Между ними проходы во двор
  sadovayaSouth('school', 'school', 'Школа', 20, 240, 167, 118, 280),
  { ...sadovayaSouth('metro-2', 'metro', 'Метро «Кленовая», выход на Садовую', 300, 160, 82, 78, 480), decor: true, closed: true },
  { ...sadovayaSouth('premises-2', 'vacant', 'Помещение на Садовой', 500, 240, 152, 201, 760), decor: true },
  sadovayaSouth('home-6', 'home', 'Дом 6', 780, 240, 155, 206, 1040),
  sadovayaSouth('home-7', 'home', 'Дом 7', 1060, 240, 168, 201, 1320),
];

// ——— Деловой квартал: вторая карта, «за железной дорогой», туда едут на метро ———
// Тот же скелет улиц, что у Кленовой (проспект сверху вниз, переулок поперёк, площадь на углу),
// поэтому тротуары, машины, насыпи и туман общие. Здания и люди — свои.
// Места с общими id (metro, shop, park, bus, school, kiosk) — те же роли в расписаниях жителей.

const PROSPEKT = 'street-3';
const PEREULOK = 'street-4';
const KIOSK_PLACE = PLACES.find((p) => p.id === 'kiosk')!;
const BUS_PLACE = PLACES.find((p) => p.id === 'bus')!;
const METRO_PLACE = PLACES.find((p) => p.id === 'metro')!;

/**
 * Площадь Гордеева (Деловой квартал) — на месте большого сквера, кольцо дорожки то же (BIG_PARK, PARK_LOOP).
 * Налоговая и бухгалтерия стоят над верхним рядом кольца, двери — на площадь. Памятник — в середине.
 */
export const PLAZA = { base: 280, statue: { x: 1060, y: 520 } } as const;

/** Аллея — полоса деревьев под площадью, у прохода к Садовой; здесь гуляют те, кто в Кленовой шёл бы в маленький сквер */
export const ALLEY: Rect = { x: 900, y: 650, w: 520, h: 190 };

/** Здание над площадью: дверь на верхнем ряду кольца, к ней — по кольцу от входа с проспекта или от прохода с Садовой */
function plazaBuilding(id: string, kind: PlaceKind, name: string, x: number, w: number, doorX: number, territoryId: string): Place {
  const door = { x: x + doorX, y: PLAZA.base + DOOR_OFFSET };
  const ring = PARK_LOOP[0].y;
  const toDoor = { x: door.x, y: ring };
  // Левая половина площади ближе к столбцу x 760, правая — к x 1360
  const side = door.x < 1060 ? PARK_LOOP[0].x : PARK_LOOP[4].x;
  const fromProspekt: Entrance = {
    door,
    front: { x: SIDEWALK.rightX, y: 740 },
    via: [{ x: 720, y: 740 }, { x: 760, y: 740 }, { x: 760, y: 620 }, { x: 760, y: ring }, toDoor],
  };
  const fromSadovaya: Entrance = {
    door,
    front: { x: 880, y: SAD_SIDEWALK.northY },
    via: [{ x: 880, y: 860 }, { x: 880, y: 620 }, { x: side, y: 620 }, { x: side, y: ring }, toDoor],
  };
  return {
    id,
    kind,
    name,
    territoryId,
    side: 'center',
    rect: { x, y: PLAZA.base - 240, w, h: 240 },
    door,
    front: fromProspekt.front,
    via: fromProspekt.via,
    entrances: [fromProspekt, fromSadovaya],
    indoor: true,
  };
}

/** Аллея: вход с прохода к Садовой */
function alley(name: string, territoryId: string): Place {
  const door = { x: ALLEY.x + 10, y: 740 };
  return {
    id: 'park',
    kind: 'park',
    name,
    territoryId,
    side: 'center',
    rect: ALLEY,
    door,
    front: { x: 880, y: SAD_SIDEWALK.northY },
    via: [{ x: 880, y: 860 }, { x: 880, y: 740 }],
    indoor: false,
  };
}

export const DELOVOY_PLACES: Place[] = [
  { ...METRO_PLACE, name: 'Метро «Деловая»', territoryId: PROSPEKT },
  // Конкурент по утреннему кофе встаёт сюда; пока свободно — просто киоск
  { ...KIOSK_PLACE, name: 'Киоск у\u00a0метро', territoryId: PROSPEKT },
  building('bc-alfa', 'office', 'БЦ «Альфа»', 'left', 100, 268, 200, PROSPEKT),
  building('bistro', 'cafe', 'Помещение под\u00a0бистро', 'left', 308, 496, 204, PROSPEKT),
  building('cowork', 'office', 'Коворкинг «Улей»', 'left', 536, 704, 183, PROSPEKT),
  // «Меридиан» — вперёд, к Садовой; за ним — БЦ «Восток», переехавший с площади (там теперь мэрия)
  building('bc-meridian', 'office', 'БЦ «Меридиан»', 'left', 832, 1040, 117, PROSPEKT),
  // Вход сбоку, над крышей «Меридиана»; сотрудники — новые жители (word.ts, TURNOVER.newOffices)
  (() => {
    const p = building('bc-vostok', 'office', 'БЦ «Восток»', 'left', 701, 890, 117, PROSPEKT);
    p.door = { x: 250, y: 856 };
    p.front = { x: sidewalkX('left'), y: 856 };
    return p;
  })(),
  building('bc-tower', 'office', 'Башня «Деловая»', 'right', 100, 348, 32, PROSPEKT),
  building('shop', 'shop', 'Магазин «Перекус»', 'right', 388, 526, 25, PROSPEKT),
  building('apart-1', 'home', 'Апартаменты «Сити»', 'right', 566, 734, 45, PROSPEKT),
  { ...BUS_PLACE, territoryId: PROSPEKT },
  // Вместо маленького сквера — старые дома купеческого квартала, вместо большого — площадь с памятником
  building('house-1', 'home', 'Особняк Гордеева', 'right', 770, 880, 70, PEREULOK),
  sadovaya('house-2', 'home', 'Доходный дом', 590, 120, 140, 60, PEREULOK),
  sadovaya('house-3', 'home', 'Дом с\u00a0арками', 730, 130, 140, 65, PEREULOK),
  // Здания и аллея — раньше площади: нажатие выбирает первое место под пальцем
  plazaBuilding('tax', 'office', 'Налоговая инспекция', 760, 280, 140, PEREULOK),
  plazaBuilding('accounting', 'office', 'Бухгалтерия «Баланс»', 1100, 260, 130, PEREULOK),
  alley('Аллея', PEREULOK),
  bigPark('Площадь Гордеева', PEREULOK),
  // Бывший БЦ «Восток» — мэрия (mayor.ts): здесь же работают её сотрудники
  sadovaya('bc-east', 'office', 'Мэрия', 900, 240, 168, 120, PEREULOK),
  sadovaya('bc-bank', 'office', 'Банк и\u00a0офисы', 1180, 240, 168, 120, PEREULOK),
  sadovayaSouth('school', 'school', 'Институт экономики', 20, 240, 167, 118, 280, PEREULOK),
  { ...sadovayaSouth('metro-2', 'metro', 'Метро «Деловая», второй выход', 300, 160, 82, 78, 480, PEREULOK), decor: true, closed: true },
  { ...sadovayaSouth('gym', 'vacant', 'Фитнес-клуб', 500, 240, 152, 201, 760, PEREULOK), decor: true },
  sadovayaSouth('apart-2', 'home', 'Жилой дом', 780, 240, 180, 196, 1040, PEREULOK),
  sadovayaSouth('bc-glass', 'office', 'БЦ «Стекло»', 1060, 240, 175, 160, 1320, PEREULOK),
];

// Places (including spread copies) keep their source key. The accessor is display-only.
for (const p of [...PLACES, ...DELOVOY_PLACES]) {
  const key = p.name;
  Object.defineProperty(p, 'name', { enumerable: true, get: () => L(key) });
}

export type DistrictId = 'klenovaya' | 'delovoy';

export interface District {
  id: DistrictId;
  /** «Кленовая», «Деловой квартал» */
  name: string;
  /** Названия улиц для подписей на карте: вертикальная и поперечная */
  streets: [string, string];
  places: Place[];
}

export const DISTRICTS: Record<DistrictId, District> = {
  klenovaya: { id: 'klenovaya', get name() { return L('Кленовая'); }, get streets() { return [L('Кленовая'), L('Садовая')] as [string, string]; }, places: PLACES },
  delovoy: { id: 'delovoy', get name() { return L('Деловой квартал'); }, get streets() { return [L('Деловой проспект'), L('Банковский переулок')] as [string, string]; }, places: DELOVOY_PLACES },
};

const BY_ID: Record<DistrictId, Map<string, Place>> = {
  klenovaya: new Map(PLACES.map((p) => [p.id, p])),
  delovoy: new Map(DELOVOY_PLACES.map((p) => [p.id, p])),
};

export function place(id: string, district: DistrictId = 'klenovaya'): Place {
  const p = BY_ID[district].get(id);
  if (!p) throw new Error(`Неизвестное место: ${id}`);
  return p;
}

export function entrancesOf(p: Place): Entrance[] {
  return p.entrances ?? [{ door: p.door, front: p.front, via: p.via }];
}

/** Вход, ближайший к точке, — для метро и сквера с несколькими входами (по прямым «кварталам», быстро) */
export function nearestFront(p: Place, from: Point): Point {
  const list = entrancesOf(p);
  let best = list[0].front;
  let bestLen = Infinity;
  for (const e of list) {
    const len = Math.abs(e.front.x - from.x) + Math.abs(e.front.y - from.y);
    if (len < bestLen) {
      bestLen = len;
      best = e.front;
    }
  }
  return best;
}

// ——— Сеть тротуаров и переходов ———

/** Отрезок, по которому ходят жители. cross — переход через дорогу (ped — со светофором) */
export interface Walkway {
  a: Point;
  b: Point;
  cross?: 'zebra' | 'ped-k' | 'ped-w' | 'ped-e';
}

const KL = SIDEWALK.leftX;
const KR = SIDEWALK.rightX;
const SN = SAD_SIDEWALK.northY;
const SS = SAD_SIDEWALK.southY;
const MID = CROSSWALK_Y + GRID.size / 2;
const EDGE_W = 20;
const EDGE_E = WORLD.width - 20;

export const WALKWAYS: Walkway[] = [
  // Кленовая: левый и правый тротуары, сверху — у киоска и под метро
  { a: { x: KL, y: 90 }, b: { x: KL, y: SIDEWALK.minY } },
  { a: { x: KL, y: SIDEWALK.minY }, b: { x: KL, y: MID } },
  { a: { x: KL, y: MID }, b: { x: KL, y: SN } },
  { a: { x: KR, y: SIDEWALK.minY }, b: { x: KR, y: MID } },
  { a: { x: KR, y: MID }, b: { x: KR, y: SN } },
  // Проход под метро и зебра посередине улицы
  { a: { x: KL, y: SIDEWALK.minY }, b: { x: ROAD_CENTER_X, y: SIDEWALK.minY } },
  { a: { x: ROAD_CENTER_X, y: SIDEWALK.minY }, b: { x: KR, y: SIDEWALK.minY } },
  { a: { x: KL, y: MID }, b: { x: KR, y: MID }, cross: 'zebra' },
  // Садовая: северный тротуар, переход через Кленовую у перекрёстка
  { a: { x: EDGE_W, y: SN }, b: { x: KL, y: SN } },
  { a: { x: KL, y: SN }, b: { x: KR, y: SN }, cross: 'ped-k' },
  { a: { x: KR, y: SN }, b: { x: EDGE_E, y: SN } },
  // Переходы через Садовую по обе стороны перекрёстка
  { a: { x: KL, y: SN }, b: { x: KL, y: SS }, cross: 'ped-w' },
  { a: { x: KR, y: SN }, b: { x: KR, y: SS }, cross: 'ped-e' },
  // Южный тротуар
  { a: { x: EDGE_W, y: SS }, b: { x: KL, y: SS } },
  { a: { x: KL, y: SS }, b: { x: ROAD_CENTER_X, y: SS } },
  { a: { x: ROAD_CENTER_X, y: SS }, b: { x: KR, y: SS } },
  { a: { x: KR, y: SS }, b: { x: EDGE_E, y: SS } },
];

const near = (a: Point, b: Point): boolean => Math.abs(a.x - b.x) < 0.5 && Math.abs(a.y - b.y) < 0.5;
const dist = (a: Point, b: Point): number => Math.hypot(a.x - b.x, a.y - b.y);

function project(p: Point, w: Walkway): Point {
  const dx = w.b.x - w.a.x;
  const dy = w.b.y - w.a.y;
  const t = Math.max(0, Math.min(1, ((p.x - w.a.x) * dx + (p.y - w.a.y) * dy) / (dx * dx + dy * dy)));
  return { x: w.a.x + dx * t, y: w.a.y + dy * t };
}

/** Ближайшая точка на тротуаре: переходы не годятся, на дороге не стоят */
export function snapToWalkway(p: Point): Point {
  let best = p;
  let bestD = Infinity;
  for (const w of WALKWAYS) {
    if (w.cross) continue;
    const q = project(p, w);
    const d = dist(p, q);
    if (d < bestD) {
      bestD = d;
      best = q;
    }
  }
  return best;
}

/** Кратчайший путь по тротуарам и переходам между двумя точками сети (обе — на отрезках) */
export function walkPath(from: Point, to: Point): Point[] {
  // Узлы: концы отрезков плюс начало и конец, разрезающие свои отрезки
  const nodes: Point[] = [];
  const idx = (p: Point): number => {
    const i = nodes.findIndex((n) => near(n, p));
    if (i >= 0) return i;
    nodes.push({ x: p.x, y: p.y });
    return nodes.length - 1;
  };
  const edges: [number, number][] = [];
  const s = idx(from);
  const t = idx(to);
  for (const w of WALKWAYS) {
    const pts = [w.a, w.b];
    for (const p of [from, to]) {
      if (!near(p, w.a) && !near(p, w.b) && dist(project(p, w), p) < 0.5) pts.splice(1, 0, p);
    }
    // Если на отрезке оба — упорядочить от a к b
    if (pts.length === 4) {
      const [m1, m2] = [pts[1], pts[2]];
      if (dist(w.a, m1) > dist(w.a, m2)) [pts[1], pts[2]] = [m2, m1];
    }
    for (let i = 0; i + 1 < pts.length; i++) edges.push([idx(pts[i]), idx(pts[i + 1])]);
  }
  // Дейкстра на нескольких десятках узлов
  const n = nodes.length;
  const best = new Array<number>(n).fill(Infinity);
  const prev = new Array<number>(n).fill(-1);
  const done = new Array<boolean>(n).fill(false);
  best[s] = 0;
  for (;;) {
    let u = -1;
    for (let i = 0; i < n; i++) if (!done[i] && best[i] < Infinity && (u < 0 || best[i] < best[u])) u = i;
    if (u < 0 || u === t) break;
    done[u] = true;
    for (const [a, b] of edges) {
      const v = a === u ? b : b === u ? a : -1;
      if (v < 0 || done[v]) continue;
      const d = best[u] + dist(nodes[u], nodes[v]);
      if (d < best[v]) {
        best[v] = d;
        prev[v] = u;
      }
    }
  }
  if (best[t] === Infinity) return [to];
  const path: Point[] = [];
  for (let v = t; v >= 0; v = prev[v]) path.unshift(nodes[v]);
  return path;
}

export function walkLength(from: Point, to: Point): number {
  const path = walkPath(from, to);
  let len = 0;
  for (let i = 1; i < path.length; i++) len += dist(path[i - 1], path[i]);
  return len;
}

/** Смещение жителя по ширине тротуара: на продольных тротуарах — вбок, на поперечных — вверх-вниз */
export function withLane(p: Point, lane: number): Point {
  const vertical = p.x === KL || p.x === KR;
  const horizontal = p.y === SIDEWALK.minY || p.y === MID || p.y === SN || p.y === SS;
  return { x: p.x + (vertical ? lane : 0), y: p.y + (horizontal ? lane : 0) };
}
