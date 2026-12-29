import verandaUrl from './art/veranda.webp';
import { FIRST_STEPS, type StepId } from '../sim/firstSteps';
import { type Cell, paintGround } from './ground';
import Phaser from 'phaser';
import { GAME_MINUTES_PER_SECOND } from '../sim/clock';
import type { Resident } from '../sim/residents';
import type { Simulation, SimEvent } from '../sim/simulation';
import { WANT_LABEL } from '../sim/demand';
import { formatMoney, PREMISES, type PremisesId } from '../sim/economy';
import type { ProjectId } from '../sim/mayor';
import { Borders, BORDER } from './borders';
import type { SkyScene } from './sky';
import { BIG_PARK, CROSSWALK_Y, DISTRICTS, GRID, place, PLAZA, ROAD, SAD_SOUTH, SADOVAYA, SQUARE, WORLD, type DistrictId, type Place } from '../sim/world';
import type { City } from '../sim/city';
import { COLORS } from './palette';
import type { FxKind } from './weatherFx';
import { Animals } from './animals';
import type { WindLevel } from '../sim/weather';
import { ART_SCALE, ATLASES, personFrame, RESIDENT_SIZE, seasonal, textureOf, type Accessory, type Facing, walkerFrame, type HeroId } from './atlas';
import { heroOf } from '../sim/regulars';
import { Traffic } from './traffic';
import { sound } from './sound';
import type { RejectReason } from '../sim/cafe';
import type { WantKind } from '../sim/demand';
import { iconUrl } from './icons';

import { L, tr, verbatim } from '../sim/i18n';
export interface SceneHooks {
  /** Точка, которую показывает сцена (её район — карта) */
  sim: Simulation;
  /** Весь город: время идёт у всех точек */
  city: City;
  getSpeed: () => number;
  lessonWalker?: () => number | undefined;
  onSelect: (resident: Resident | null) => void;
  /** Нажали на здание (или на пустое место — null) */
  onPlace: (place: Place | null) => void;
  /** Компьютерная раскладка: карта целиком по высоте, а не по ширине */
  wide: () => boolean;
  onFrame: () => void;
  onDayEnd: () => void;
  /** Факт покупки для подсказки первого гостя; ядро не меняем. */
  onSale?: (sale: Extract<SimEvent, { type: 'sale' }>) => void;
  /** Выполнен шаг из «Первых шагов» */
  onStep?: (id: StepId) => void;
  onBankrupt: () => void;
  /** Сцена создана и нарисована */
  onCreate?: () => void;
  /**
   * Сцена соседнего района (деловой квартал): рисуется поверх главной, восточнее, за общей насыпью.
   * Камерой, жестами и временем управляет главная сцена (Кленовая)
   */
  host?: StreetScene;
  /** Небо над городом: туман и погода одним слоем поверх всех районов */
  sky?: SkyScene;
  /** Игрок прокрутил карту в другой район — панель переключается на него */
  onLook?: (district: DistrictId) => void;
}

/** Где район в общем мире: деловой квартал — восточнее Кленовой, за общей железной дорогой */
export const DISTRICT_X: Record<DistrictId, number> = { klenovaya: 0, delovoy: WORLD.width + BORDER.side };

const REASON_SHORT: Record<RejectReason, string> = {
  'not-open': '',
  get closed() { return L('закрыто'); },
  get expensive() { return L('дорого'); },
  get 'off-route'() { return L('не по пути'); },
  get 'no-item'() { return L('нет в меню'); },
  get queue() { return L('очередь'); },
  get 'no-time'() { return L('не дождался'); },
  get mood() { return L('не сегодня'); },
  get 'out-of-stock'() { return L('кончилось'); },
  get unaware() { return L('не знает о заведении'); },
  get rival() { return L('к конкуренту'); },
  get taste() { return L('не его вкус'); },
  get 'no-staff'() { return L('некому обслужить'); },
  get company() { return L('компания против'); },
};

const FONT = 'Inter, system-ui, sans-serif';

/** Значок причины отказа (иконки из art/icons); нет значка — всплывает слово */
const REASON_ICON: Partial<Record<RejectReason, string>> = {
  expensive: 'ms-cushion',
  'off-route': 'steps',
  queue: 'mk-happy',
  'no-time': 'mk-happy',
  'out-of-stock': 'box',
  closed: 'reason-closed',
  rival: 'reason-rival',
};
/** Чего хотел житель — значок, перечёркнутый, если этого нет в меню */
const WANT_ICON: Record<WantKind, string> = {
  coffee: 'kind-coffee',
  tea: 'kind-tea',
  snack: 'croissant',
  lunch: 'lunch',
  bar: 'beer',
};

/** Ширина Кленовой с домами: на телефоне по ней подбирается исходный масштаб */
const KLENOVAYA_WIDTH = 720;

/** Насколько темно на улице: 0 днём, 0.42 глубокой ночью */
const MAX_DARK = 0.42;
const NIGHT_COLOR = 0x1b2340;

function darkness(minute: number): number {
  const h = minute / 60;
  const MAX = MAX_DARK;
  if (h >= 7 && h < 18) return 0;
  if (h >= 18 && h < 21) return ((h - 18) / 3) * MAX;
  if (h >= 5 && h < 7) return ((7 - h) / 2) * MAX;
  return MAX;
}


/** Какой спрайт у какого места. Кафе меняет вид в зависимости от состояния */
const BUILDING_SPRITE: Record<string, string> = {
  metro: 'building-metro',
  'home-1': 'building-home-a-left',
  cafe: 'building-cafe-rent',
  kiosk: 'building-kiosk-rent',
  'home-2': 'building-home-c-left',
  'office-north': 'building-office-left',
  'office-bc': 'building-bc-right',
  shop: 'building-shop-right',
  'home-3': 'building-home-d-right',
  // Садовая: все дома крышей вверх, как на Кленовой; у южной стороны двери во дворе
  'home-4': 'building-home-e',
  'home-5': 'building-home-f',
  school: 'building-school',
  'metro-2': 'building-metro-exit2-north',
  'premises-2': 'building-premises2-rent',
  'home-6': 'building-home-g',
  'home-7': 'building-home-h',
};

/** Деловой квартал: здания из Magnific (scripts/pack_delovoy.py) */
const DELOVOY_SPRITE: Record<string, string> = {
  metro: 'building-metro',
  kiosk: 'building-kiosk-rent',
  'bc-alfa': 'building-dl-alfa',
  bistro: 'building-bistro-rent',
  cowork: 'building-dl-cowork',
  'bc-meridian': 'building-dl-meridian',
  'bc-vostok': 'building-dl-east',
  'bc-tower': 'building-dl-tower',
  shop: 'building-dl-shop',
  'apart-1': 'building-dl-apart-1',
  'bc-east': 'building-dl-cityhall',
  'bc-bank': 'building-dl-bank',
  school: 'building-dl-institute',
  'metro-2': 'building-metro-exit2-north',
  gym: 'building-dl-gym',
  'apart-2': 'building-dl-apart-2',
  'bc-glass': 'building-dl-glass',
  tax: 'building-dl-tax',
  accounting: 'building-dl-accounting',
  'house-1': 'building-dl-house-1',
  'house-2': 'building-dl-house-2',
  'house-3': 'building-dl-house-3',
};

const SPRITES: Record<DistrictId, Record<string, string>> = { klenovaya: BUILDING_SPRITE, delovoy: DELOVOY_SPRITE };

/** Помещения с залом: гости видны в витринах, у входа меню-доска и терраса */
const HALLS = new Set(['cafe', 'bistro']);

/** Подпись помещения: насколько ниже верхнего края здания её центр */
const LABEL_ROOF = 10;

/** Карта на экране чуть выше мира: сверху полоса, чтобы подпись киоска у края помещалась на его крыше */
const MAP = { top: -48, height: WORLD.height + 48 } as const;

/** Куда можно прокрутить камеру: район с его границами — лесом, насыпями и рекой (borders.ts) */
const VIEW = {
  left: -BORDER.side - 120,
  right: WORLD.width + BORDER.side + 120,
  top: -BORDER.top - 80,
  bottom: WORLD.height + BORDER.bottom + 80,
} as const;

/** Цоколь здания чуть ниже основания, чтобы не было щели до полосы у двери */
const BASE_SHIFT = 4;

/** Слои глубины: всё на улице сортируется по y основания, сверху — ночь, свет и подписи */
const DEPTH = { ground: -1000, night: 5000, lights: 5001, sky: 5002, labels: 5003, floats: 5004 } as const;

/** Погода для просмотра из адресной строки: только картинка, симуляция не меняется */
const WEATHER_OVERRIDE: { kind?: FxKind; wind?: WindLevel } = (() => {
  const q = new URLSearchParams(typeof location === 'undefined' ? '' : location.search);
  const kind = q.get('weather');
  const wind = q.get('wind');
  return {
    kind: kind && ['sunny', 'hot', 'cloudy', 'rain', 'snow', 'frost'].includes(kind) ? (kind as FxKind) : undefined,
    wind: wind && ['0', '1', '2'].includes(wind) ? (Number(wind) as WindLevel) : undefined,
  };
})();

/** Дорожки сквера по сетке: ряд от входа с Кленовой и столбец к выходу на Садовую */
const PARK_PATH = { row: 880, col: 660 } as const;

/** Предметы улицы и сквера: [кадр, x, y основания] */
const PROPS: [string, number, number][] = [
  // Кленовая
  ['prop-lamp', 296, 330],
  ['prop-lamp', 296, 610],
  ['prop-lamp', 296, 880],
  ['prop-lamp', 424, 230],
  ['prop-lamp', 424, 480],
  ['prop-lamp', 424, 700],
  ['prop-bin', 256, 300],
  ['prop-bin', 464, 572],
  // Сквер на углу: дорожка от Кленовой, к ней — дорожка с Садовой, на их стыке фонтан
  ['prop-bus-stop', 520, 1040],
  ['prop-fountain', 680, 874],
  ['prop-hedge', 640, 784],
  ['prop-tree-round', 515, 850],
  ['prop-tree-tall', 745, 820],
  ['prop-tree-round', 822, 868],
  ['prop-flowerbed', 598, 866],
  ['prop-bush', 762, 872],
  ['prop-lamp', 628, 878],
  ['prop-bench', 545, 952],
  ['prop-bench', 790, 952],
  ['prop-bin', 604, 996],
  ['prop-lamp', 716, 1000],
  ['prop-flowerbed', 785, 1002],
  ['prop-bush', 632, 1034],
  ['prop-bushes', 735, 1036],
  ['prop-tree-tall', 838, 1022],
  // Садовая: фонари у бордюров
  ['prop-lamp', 120, 1078],
  ['prop-lamp', 620, 1078],
  ['prop-lamp', 980, 1078],
  ['prop-lamp', 1320, 1078],
  // Южный тротуар: фонари у дальнего края, напротив проходов во двор, чтобы не висели над дорогой
  ['prop-lamp', 240, 1236],
  ['prop-lamp', 720, 1236],
  ['prop-lamp', 1080, 1236],
  ['prop-lamp', 1400, 1236],
  ['prop-bin', 1160, 1076],
  ['prop-bin', 880, 1236],
  // Большой сквер за Кленовой: дорожка кольцом (BIG_PARK), внутри пруд и аттракционы, снаружи деревья
  ['prop-tree-round', 770, 130],
  ['prop-tree-tall', 900, 90],
  ['prop-tree-tall', 1010, 60],
  ['prop-tree-tall', 1220, 110],
  ['prop-tree-round', 1370, 190],
  ['prop-tree-tall', 760, 250],
  ['prop-tree-round', 990, 250],
  ['prop-tree-round', 1290, 250],
  ['prop-tree-round', 810, 570],
  ['prop-tree-tall', 1290, 580],
  ['prop-tree-tall', 1400, 580],
  ['prop-tree-round', 1400, 720],
  ['prop-tree-round', 990, 720],
  ['prop-tree-round', 800, 800],
  ['prop-tree-tall', 940, 800],
  ['prop-tree-round', 1030, 800],
  ['prop-tree-round', 1200, 800],
  ['prop-tree-tall', 1320, 800],
  ['prop-playground', 1110, 240],
  ['prop-carousel', 835, 445],
  ['prop-kidtrain', 1260, 480],
  ['prop-icecream', 1110, 700],
  ['prop-bench', 1030, 565],
  ['prop-bench', 1180, 712],
  ['prop-bin', 1060, 712],
  ['prop-bench', 1260, 680],
  ['prop-bench', 1200, 272],
  ['prop-lamp', 730, 450],
  ['prop-lamp', 1392, 450],
  ['prop-lamp', 960, 272],
  ['prop-lamp', 1000, 652],
  // Двор южной стороны Садовой: у дверей кадки и скамейки, проходы между домами свободны
  ['prop-planter', 64, 1436],
  ['prop-bench', 590, 1434],
  ['prop-planter', 880, 1430],
  ['prop-bench', 1150, 1436],
  ['prop-bush', 1372, 1290],
  // За южной стороной Садовой
  ['prop-tree-tall', 1395, 1330],
  ['prop-tree-round', 1390, 1440],
  ['prop-tree-round', 1320, 1520],
  ['prop-tree-tall', 90, 1540],
  ['prop-tree-round', 420, 1530],
  ['prop-tree-tall', 700, 1545],
  ['prop-tree-round', 980, 1540],
  ['prop-tree-tall', 1180, 1545],
  // Пруд в большом сквере
  ['prop-pond', 1033, 548],
  ...parkFence(),
];

/**
 * Деловой квартал: улица как на Кленовой, но вместо большого сквера — площадь Гордеева с памятником,
 * над ней налоговая и бухгалтерия, под ней аллея; вместо маленького сквера — три старых дома.
 */
const inBigPark = (x: number, y: number) => x >= 700 && y <= 842;
const inSquare = (x: number, y: number) => x >= SQUARE.x && x <= SQUARE.x + SQUARE.w && y >= SQUARE.y && y <= SQUARE.y + SQUARE.h;
const DELOVOY_PROPS: [string, number, number][] = [
  ...PROPS.filter(([f, x, y]) => f === 'prop-bus-stop' || (!f.startsWith('prop-fence') && !inBigPark(x, y) && !inSquare(x, y))),
  // Площадь: памятник основателю посередине, вокруг клумбы, скамейки и фонари
  ['prop-statue-founder', PLAZA.statue.x, PLAZA.statue.y],
  ['prop-flowerbed', 880, 410],
  ['prop-flowerbed', 1240, 410],
  ['prop-flowerbed', 880, 560],
  ['prop-flowerbed', 1240, 560],
  ['prop-bench', 990, 372],
  ['prop-bench', 1130, 372],
  ['prop-bench', 990, 592],
  ['prop-bench', 1130, 592],
  ['prop-lamp', 800, 352],
  ['prop-lamp', 1320, 352],
  ['prop-lamp', 800, 592],
  ['prop-lamp', 1320, 592],
  // У зданий площади: кадки у дверей
  ['prop-planter', 852, 278],
  ['prop-planter', 948, 278],
  ['prop-planter', 1182, 278],
  ['prop-planter', 1278, 278],
  // По краям площади — деревья
  ['prop-bush', 720, 140],
  ['prop-bush', 720, 470],
  ['prop-tree-round', 1410, 180],
  ['prop-tree-tall', 1410, 470],
  ['prop-tree-round', 720, 620],
  // Аллея: ряд деревьев и скамейки под ними
  ['prop-tree-tall', 940, 700],
  ['prop-tree-round', 1060, 690],
  ['prop-tree-tall', 1180, 700],
  ['prop-tree-round', 1300, 690],
  ['prop-tree-tall', 1410, 700],
  ['prop-bench', 1000, 772],
  ['prop-bench', 1240, 772],
  ['prop-bin', 1120, 770],
  ['prop-lamp', 1120, 836],
  ['prop-tree-round', 940, 840],
  ['prop-tree-tall', 1060, 842],
  ['prop-tree-round', 1300, 840],
  ['prop-tree-round', 1410, 842],
  // Между особняком и проходом — газон с деревьями
  ['prop-tree-round', 750, 800],
  ['prop-tree-tall', 820, 760],
  ['prop-bush', 790, 872],
  ['prop-tree-round', 820, 690],
  // Двор у старых домов
  ['prop-planter', 714, 1040],
  ['prop-bin', 584, 1036],
];

const DISTRICT_PROPS: Record<DistrictId, [string, number, number][]> = { klenovaya: PROPS, delovoy: DELOVOY_PROPS };

/** Улучшения мэрии (mayor.ts): что появляется на карте; пока строят — заборчики на тех же местах */
const STREET_FLOWERS: [string, number, number][] = [
  ['prop-flowerbed', 296, 470],
  ['prop-flowerbed', 296, 750],
  ['prop-flowerbed', 424, 360],
  ['prop-flowerbed', 424, 590],
];
const METRO_BIKES: [string, number, number][] = [['prop-bikes', 220, 118]];
const CIVIC_PROPS: Record<DistrictId, Partial<Record<ProjectId, [string, number, number][]>>> = {
  klenovaya: {
    bikes: [['prop-bikes', 486, 104]],
    trees: [
      ['prop-tree-round', 380, 1074],
      ['prop-tree-tall', 800, 1074],
      ['prop-tree-round', 1150, 1074],
    ],
    flowers: STREET_FLOWERS,
    lights: [
      ['prop-lamp', 330, 1440],
      ['prop-bench', 420, 1436],
      ['prop-lamp', 1010, 1440],
      ['prop-bench', 760, 1436],
    ],
    yard: [['prop-playground', 560, 1528]],
    fair: [
      ['prop-icecream', 880, 700],
      ['prop-carousel', 1330, 360],
    ],
  },
  delovoy: {
    bikes: METRO_BIKES,
    trees: [
      ['prop-tree-round', 296, 240],
      ['prop-tree-tall', 424, 830],
      ['prop-tree-round', 296, 900],
    ],
    flowers: STREET_FLOWERS,
    lights: [
      ['prop-lamp', 880, 836],
      ['prop-lamp', 1360, 836],
      ['prop-bench', 1360, 772],
    ],
    green: [
      ['prop-tree-round', 860, 486],
      ['prop-tree-round', 1260, 486],
      ['prop-planter', 940, 600],
      ['prop-planter', 1180, 600],
    ],
    fair: [
      ['prop-icecream', 870, 660],
      ['prop-icecream', 1250, 660],
    ],
  },
};

/** Ограда большого сквера за Кленовой: вдоль леса, насыпи и дворов; со стороны маленького сквера — вход */
function parkFence(): [string, number, number][] {
  const out: [string, number, number][] = [];
  const left = 700;
  const right = WORLD.width - 10;
  const bottom = 842;
  for (let x = left + 40; x <= right - 40; x += 80) out.push(['prop-fence-h', x, 14]);
  for (let x = 900; x <= right - 40; x += 80) out.push(['prop-fence-h', x, bottom]);
  for (let y = 98; y <= bottom - 2; y += 80) out.push(['prop-fence-v', right, y]);
  for (let y = 98; y <= 700; y += 80) out.push(['prop-fence-v', left + 6, y]);
  return out;
}

/** Помещения под бизнес игрока: спрайты «сдаётся» и «открыто», окна, подписи */
const PREMISES_ART: Record<string, { rent: string; open: string; lights: string; rival: string; moved?: string; windows: { x: number; y: number; w: number; h: number }[] }> = {
  cafe: { rent: 'building-cafe-rent', open: 'building-cafe-open', lights: 'building-cafe-lights', rival: 'building-cafe-rival', windows: [] },
  bistro: { rent: 'building-bistro-rent', open: 'building-bistro-open', lights: 'building-bistro-open-lights', rival: 'building-bistro-open', windows: [] },
  kiosk: { rent: 'building-kiosk-rent', open: 'building-kiosk-open', lights: 'building-kiosk-lights', rival: 'building-kiosk-rival', windows: [{ x: 18, y: 40, w: 56, h: 24 }] },
  // Помещение на Садовой: пекарня игрока (гостевая точка района)
  'premises-2': {
    rent: 'building-premises2-rent',
    open: 'building-bakery-open',
    lights: 'building-bakery-open-lights',
    rival: 'building-premises2-rent',
    // Сюда переехало кафе игрока (slot.ts: переезд)
    moved: 'building-premises2-open',
    windows: [],
  },
  // Деловой: бывший фитнес-клуб сдаёт город с торгов (slot.ts) — там может открыться новый конкурент
  gym: {
    rent: 'building-dl-gym',
    open: 'building-dl-gym',
    lights: 'building-dl-gym-lights',
    rival: 'building-dl-gym',
    // Сюда переехало бистро игрока
    moved: 'building-dl-gym-bistro',
    windows: [],
  },
};

interface Shop {
  place: Place;
  sprite: Phaser.GameObjects.Image;
  name: Phaser.GameObjects.Text;
  status: Phaser.GameObjects.Text;
}

/** Окна кафе в координатах спрайта: гости видны в витринах, ночью и вне часов работы — темно */
const CAFE_WINDOWS = [
  { x: 19, y: 124, w: 80, h: 46 },
  { x: 118, y: 124, w: 50, h: 46 },
];
const CAFE_DOOR_GLASS = { x: 184, y: 132, w: 24, h: 28 };
/** Гость в витрине: размер относительно жителя на улице (он в глубине зала) и какая доля спрайта видна над подоконником */
const GUEST_SCALE = 0.8;
const GUEST_SHOW = 0.55;
/** Окна бистро (Деловой квартал): витрина под навесом и стекло двери */
const BISTRO_WINDOWS = [
  { x: 12, y: 140, w: 82, h: 30 },
  { x: 96, y: 140, w: 84, h: 30 },
];
const BISTRO_DOOR_GLASS = { x: 192, y: 146, w: 22, h: 28 };

interface Walker {
  /** Герой со своим человечком (у него и свои вещи в руках — портфель и трость типа не нужны) */
  hero: HeroId | null;
  sprite: Phaser.GameObjects.Image;
  /** Аксессуар поверх жителя: портфель, рюкзак, трость, стаканчик, пакет */
  acc: Phaser.GameObjects.Image;
  /** До какой минуты игры в руке стаканчик (купил у тебя) и пакет (вышел из «Продуктов») */
  coffeeUntil: number;
  bagUntil: number;
  inShop: boolean;
  facing: Facing;
  flip: boolean;
  lastX: number;
  lastY: number;
}

export class StreetScene extends Phaser.Scene {
  private hooks!: SceneHooks;
  private marks!: Phaser.GameObjects.Graphics;
  /** Звёздочки над знакомыми лицами */
  private faces!: Phaser.GameObjects.Graphics;
  private guests!: Phaser.GameObjects.Graphics;
  private night!: Phaser.GameObjects.Graphics;
  private animals!: Animals;
  /** Деревья качаются на ветру */
  private borders!: Borders;
  private trees: { img: Phaser.GameObjects.Image; phase: number }[] = [];
  private treeBases: { x: number; y: number }[] = [];
  private shops: Shop[] = [];
  private menuBoard!: Phaser.GameObjects.Image;
  /** Деревянный настил с кашпо и скамьёй — у кафе с залом, когда в нём кто-то работает */
  private terrace!: Phaser.GameObjects.Image;
  /** Летняя веранда перед своей точкой (calendar.ts): видна, когда открыта */
  private veranda!: Phaser.GameObjects.Image;
  /** Улучшения и события, видимые на улице */
  private noCoffee!: Phaser.GameObjects.Image;
  /** Навес над киоском — появляется на улице, когда куплен на стойке */
  private kioskAwning: Phaser.GameObjects.Image | null = null;
  private tent!: Phaser.GameObjects.Image;
  /** Свет ночью: пятна под фонарями и от витрин */
  private pools: Phaser.GameObjects.Image[] = [];
  private spills: { place: Place; image: Phaser.GameObjects.Image }[] = [];
  traffic!: Traffic;
  private windowLights: { place: Place; image: Phaser.GameObjects.Image }[] = [];
  private walkers: Walker[] = [];
  private guestSpots: { r: Resident; x: number; y: number }[] = [];
  /** Гости в витрине: те же спрайты жителей, по пояс, за подоконником */
  private guestSprites: Phaser.GameObjects.Image[] = [];
  private selected: Resident | null = null;
  selectedPlace: Place | null = null;
  private highlight!: Phaser.GameObjects.Graphics;
  /** Подписи на карте: держим их читаемыми при любом масштабе */
  private labels: Phaser.GameObjects.Text[] = [];
  /** Камера: центр в координатах мира и масштаб. Пока игрок не трогал масштаб — подбираем сами */
  private view = { cx: KLENOVAYA_WIDTH / 2, cy: 0, zoom: 1, auto: true };
  /** Соседний район на той же карте (у главной сцены) */
  private neighbor: StreetScene | null = null;
  /** Какой район сейчас в панели: кнопка «вся улица» показывает его */
  private focus: DistrictId = 'klenovaya';
  private touches = new Map<number, { x: number; y: number }>();
  private gesture: { x: number; y: number; moved: boolean; pinch: number; zoom: number } | null = null;

  constructor(key = 'street') {
    super(key);
  }

  /** Соседний район рисует другая сцена: эта управляет только своей картинкой */
  private get host(): StreetScene | null {
    return this.hooks.host ?? null;
  }

  /** Где этот район в общем мире */
  private get offset(): number {
    return DISTRICT_X[this.district];
  }

  init(hooks: SceneHooks): void {
    this.hooks = hooks;
  }

  /** Какую точку показывает сцена — чтобы не пересоздавать её при повторном переходе */
  get hooksSim(): Simulation | null {
    return this.hooks?.sim ?? null;
  }

  private get district(): DistrictId {
    return this.hooks.sim.district;
  }

  private get places(): Place[] {
    return DISTRICTS[this.district].places;
  }

  private at(id: string): Place {
    return place(id, this.district);
  }

  /** Both language atlases are preloaded. Swap textures on existing sprites, without touching the camera or scene lifecycle. */
  refreshLanguage(): void {
    if (!this.sys.isActive()) return;
    for (const obj of this.children.list) {
      if (obj instanceof Phaser.GameObjects.Image && ['buildings', 'buildings-en'].includes(obj.texture.key)) {
        const frame = String(obj.frame.name);
        obj.setTexture(textureOf(frame), frame);
      }
    }
  }

  // The VK build is Russian-only. Avoid decoding and uploading a second
  // building atlas while Bridge requests and menu input are pending.
  private streetAtlases() {
    return Object.entries(ATLASES).filter(([key]) =>
      import.meta.env.VITE_PLATFORM !== 'vk' || key !== 'buildings-en');
  }

  preload(): void {
    for (const [key, atlas] of this.streetAtlases()) this.load.image(key, atlas.url);
    // Значки причин над уходящими жителями — из общего набора иконок
    const names = new Set([...Object.values(REASON_ICON), ...Object.values(WANT_ICON)]);
    for (const n of names) {
      const u = iconUrl(n);
      if (u) this.load.image(`icon-${n}`, u);
    }
    this.load.image('veranda', verandaUrl);
  }

  create(): void {
    for (const [key, atlas] of this.streetAtlases()) {
      const tex = this.textures.get(key);
      for (const [name, [x, y, w, h]] of Object.entries(atlas.frames)) {
        if (!tex.has(name)) tex.add(name, 0, x * ART_SCALE, y * ART_SCALE, w * ART_SCALE, h * ART_SCALE);
      }
    }
    this.drawGround();
    this.drawBuildings();
    const props = DISTRICT_PROPS[this.district];
    for (const [frame, x, y] of props) {
      const img = this.prop(frame, x, y);
      if (frame.startsWith('prop-tree')) {
        this.trees.push({ img, phase: x * 0.013 + y * 0.007 });
        this.treeBases.push({ x, y });
      }
    }
    for (const [id, list] of Object.entries(CIVIC_PROPS[this.district]) as [ProjectId, [string, number, number][]][]) {
      this.civic.set(id, {
        done: list.map(([f, x, y]) => this.prop(f, x, y).setVisible(false)),
        fence: list.map(([, x, y]) => this.prop('prop-fence-h', x, y + 4).setScale(0.6 / ART_SCALE).setVisible(false)),
      });
    }
    const c = this.at(this.district === 'delovoy' ? 'bistro' : 'cafe');
    this.menuBoard = this.prop('prop-menu-board', 246, c.rect.y + c.rect.h + 34);
    const cBase = c.rect.y + c.rect.h;
    this.terrace = this.prop('prop-cafe-terrace', c.rect.x + 12 + 90, cBase + 23).setDepth(cBase + 0.2);
    // 300×189 px → 150 мир: перед фасадом слева от двери, на тротуаре
    this.veranda = this.add.image(c.rect.x + 92, cBase + 44, 'veranda').setOrigin(0.5, 1).setScale(0.5).setDepth(cBase + 44).setVisible(false);
    // Накладки «витрина» и «интерьер» были нарисованы под старый фасад; новые — в работе (интерьер кафе)
    this.noCoffee = this.prop('prop-sign-no-coffee', c.rect.x + 204 - 30, cBase + 6).setDepth(cBase + 0.4);
    // Новогодняя ёлка — в сквере, у фонтана со стороны Садовой
    if (this.hooks.sim.holiday && this.district === 'klenovaya') this.prop('prop-city-tree', 700, 960);
    // В деловом квартале — на площади Гордеева, слева от памятника
    if (this.hooks.sim.holiday && this.district === 'delovoy') this.prop('prop-city-tree', 900, 500);
    // Палатка фестиваля — в сквере у входа с улицы (в деловом квартале — на площади справа)
    this.tent = this.district === 'delovoy' ? this.prop('prop-festival-tent', 1230, 520) : this.prop('prop-festival-tent', SQUARE.x + 300, SQUARE.y + 150);
    for (const [frame, x, y] of props) {
      if (frame !== 'prop-lamp') continue;
      this.pools.push(this.light('light-lamp-pool', x, y + 6));
    }
    for (const p of this.places) {
      if (p.kind !== 'cafe' && p.kind !== 'shop') continue;
      const base = p.rect.y + p.rect.h;
      const spill = this.light('light-shop-spill', p.rect.x + p.rect.w / 2, base + 14);
      if (p.id === 'kiosk') spill.setScale(0.6 / ART_SCALE);
      this.spills.push({ place: p, image: spill });
    }
    // У соседа западную полосу (насыпь, конец Садовой) рисует главная сцена
    this.traffic = new Traffic(this, this.hooks.sim, DEPTH.lights, !this.host);
    this.borders = new Borders(this, !this.host, this.offset);

    this.guests = this.add.graphics().setDepth(c.rect.y + c.rect.h + 0.5);
    this.marks = this.add.graphics();
    this.faces = this.add.graphics().setDepth(DEPTH.labels);
    this.night = this.add.graphics().setDepth(DEPTH.night);
    this.animals = new Animals(this, this.hooks.sim.residents, this.treeBases);
    for (const shop of this.shops) {
      // Одно правило для всех помещений: подпись по центру здания, на краю крыши
      const x = shop.sprite.x;
      const y = shop.sprite.getTopCenter().y + LABEL_ROOF;
      shop.name = this.label(x, y, '', 20, true);
      shop.status = this.label(x, y + 25, '', 16, false);
    }

    this.walkers = this.hooks.sim.residents.map((r) => ({
      hero: heroOf(r.name),
      sprite: this.add
        .image(r.pos.x, r.pos.y, ...walkerFrame(r.kind, heroOf(r.name), 'down', 0))
        .setOrigin(0.5, RESIDENT_SIZE.feet / RESIDENT_SIZE.h)
        .setScale(1 / ART_SCALE),
      acc: this.add
        .image(r.pos.x, r.pos.y, textureOf('acc-cane-down'), 'acc-cane-down')
        .setOrigin(0.5, RESIDENT_SIZE.feet / RESIDENT_SIZE.h)
        .setScale(1 / ART_SCALE)
        .setVisible(false),
      coffeeUntil: -1,
      bagUntil: -1,
      inShop: false,
      facing: 'down' as Facing,
      flip: false,
      lastX: r.pos.x,
      lastY: r.pos.y,
    }));
    this.highlight = this.add.graphics().setDepth(DEPTH.labels - 0.5);
    if (this.host) {
      // Сосед не ловит жесты и не красит фон: под ним видна главная сцена
      this.input.enabled = false;
      this.host.attach(this);
    } else this.setupCamera();
    this.hooks.onCreate?.();
  }

  // ——— Камера: перетаскивание, щипок, колесо, кнопки ———
  // Канвас рисуется в физических пикселях экрана (чётко на телефонах), поэтому все «экранные»
  // размеры ниже умножаются на px — сколько пикселей канваса в одном CSS-пикселе.

  private get px(): number {
    return 1 / this.scale.zoom;
  }

  /** Масштаб «по размеру»: на телефоне Кленовая во всю ширину, на компьютере — весь район */
  private baseZoom(): number {
    const { width: w, height: h } = this.scale;
    const contain = Math.min(w / WORLD.width, h / MAP.height);
    return this.hooks.wide() ? contain : Math.max(contain, w / KLENOVAYA_WIDTH);
  }

  private zoomLimits(): [number, number] {
    const { width: w, height: h } = this.scale;
    // Отдалить можно до всего города: с кварталом — оба района рядом
    const contain = Math.min(w / this.cityWidth, h / MAP.height);
    return [contain, Math.max(this.baseZoom() * 2.6, 1.4 * this.px)];
  }

  /** Сколько CSS-пикселей снизу карты закрыто нижним листом */
  private covered = 0;

  /** Открылся сосед: туман расходится над обоими районами, камера ведёт его вместе с собой */
  attach(n: StreetScene): void {
    this.neighbor = n;
    this.hooks.sky?.setDistricts([0, n.offset]);
    n.events.once('shutdown', () => {
      if (this.neighbor === n) this.neighbor = null;
    });
    this.applyView();
  }

  /** Ширина города на карте: Кленовая или Кленовая с кварталом */
  private get cityWidth(): number {
    return this.neighbor ? this.neighbor.offset + WORLD.width : WORLD.width;
  }

  /** Куда можно прокрутить камеру: с соседом — дальше на восток */
  private get bounds(): { left: number; right: number; top: number; bottom: number } {
    return { ...VIEW, right: this.cityWidth + BORDER.side + 120 };
  }

  /** Камера соседа повторяет главную со сдвигом: мир один */
  private follow(cam: Phaser.Cameras.Scene2D.Camera, v: { cx: number; cy: number; zoom: number }): void {
    const own = this.cameras.main;
    if (own.x !== cam.x || own.y !== cam.y || own.width !== cam.width || own.height !== cam.height) own.setViewport(cam.x, cam.y, cam.width, cam.height);
    this.view.cx = v.cx - this.offset;
    this.view.cy = v.cy;
    this.view.zoom = v.zoom;
    own.setZoom(v.zoom);
    own.centerOn(this.view.cx, v.cy);
    const k = Math.max(1, (0.62 * this.px) / v.zoom);
    for (const l of this.labels) l.setScale(k);
  }

  /** Какой район в панели: от него зависит «вся улица» */
  setFocus(district: DistrictId): void {
    this.focus = district;
  }

  /** Плавно перевести камеру в район (кнопка района, карточка «квартал открыт») */
  flyTo(district: DistrictId): void {
    this.focus = district;
    const v = this.view;
    const to = DISTRICT_X[district] + (v.zoom <= this.baseZoom() + 0.01 && !this.hooks.wide() ? KLENOVAYA_WIDTH / 2 : WORLD.width / 2);
    const from = v.cx;
    this.flight?.stop();
    this.flight = this.tweens.addCounter({
      from: 0,
      to: 1,
      duration: Math.min(1400, 500 + Math.abs(to - from) * 0.4),
      ease: 'Sine.easeInOut',
      onUpdate: (t) => {
        v.cx = from + (to - from) * (t.getValue() ?? 0);
        this.applyView();
      },
    });
  }

  private flight?: Phaser.Tweens.Tween;

  /** «📍»: плавно поставить здание в центр кадра (в своём или соседнем районе) */
  lookAt(r: { x: number; y: number; w: number; h: number }): void {
    if (this.host) {
      this.host.lookAt({ ...r, x: r.x + this.offset });
      return;
    }
    const v = this.view;
    const cam = this.cameras.main;
    const b = this.bounds;
    const fx = v.cx;
    const fy = v.cy;
    const fz = v.zoom;
    const tx = r.x + r.w / 2;
    const ty = r.y + r.h / 2;
    // У края карты камера упирается в границу: чтобы здание встало в центр, кадр нужно сузить — приближаем
    const room = Math.min(tx - b.left, b.right - tx);
    const roomY = Math.min(ty - b.top, b.bottom - ty);
    const need = Math.max(cam.width / (2 * Math.max(1, room)), cam.height / (2 * Math.max(1, roomY)));
    const tz = Phaser.Math.Clamp(Math.max(fz, need), ...this.zoomLimits());
    if (tz !== fz) v.auto = false;
    this.flight?.stop();
    this.flight = this.tweens.addCounter({
      from: 0,
      to: 1,
      duration: Math.min(1200, 400 + Math.hypot(tx - fx, ty - fy) * 0.4),
      ease: 'Sine.easeInOut',
      onUpdate: (t) => {
        const k = t.getValue() ?? 0;
        v.zoom = fz + (tz - fz) * k;
        v.cx = fx + (tx - fx) * k;
        v.cy = fy + (ty - fy) * k;
        this.applyView();
      },
    });
  }

  /** Какой район сейчас в центре кадра */
  viewDistrict(): DistrictId {
    return this.neighbor && this.view.cx > WORLD.width + BORDER.side / 2 ? this.neighbor.district : this.district;
  }

  /** Центр кадра перешёл в другой район — сказать панели */
  private lookAround(): void {
    if (!this.neighbor) return;
    const d = this.viewDistrict();
    if (d === this.focus) return;
    this.focus = d;
    this.hooks.onLook?.(d);
  }

  private setupCamera(): void {
    this.cameras.main.setBackgroundColor('#e6e2da');
    this.input.addPointer(1);
    // Свёрнутый лист закругляется поверх карты на 14 px
    if (!this.covered && !this.hooks.wide()) this.covered = 14;
    // Начинаем сверху улицы: там метро и свободные помещения
    this.view.zoom = this.baseZoom();
    // Сверху видна только кромка леса: первым на экране — метро и свободные помещения
    this.view.cy = MAP.top + this.scale.height / 2 / this.view.zoom;
    this.fitViewport();
    const onResize = () => {
      if (this.view.auto) this.view.zoom = this.baseZoom();
      this.fitViewport();
    };
    this.scale.on('resize', onResize);
    // Сцену пересоздают при переходе в другой район — слушатель масштаба уходит вместе с ней
    this.events.once('shutdown', () => this.scale.off('resize', onResize));
    this.events.once('destroy', () => this.scale.off('resize', onResize));

    this.input.on('pointerdown', (p: Phaser.Input.Pointer) => {
      this.touches.set(p.id, { x: p.x, y: p.y });
      if (this.touches.size === 1) this.gesture = { x: p.x, y: p.y, moved: false, pinch: 0, zoom: this.view.zoom };
      else if (this.gesture) {
        const [a, b] = [...this.touches.values()];
        this.gesture.pinch = Math.hypot(a.x - b.x, a.y - b.y);
        this.gesture.zoom = this.view.zoom;
        this.gesture.moved = true;
      }
    });
    this.input.on('pointermove', (p: Phaser.Input.Pointer) => {
      const prev = this.touches.get(p.id);
      if (!prev || !this.gesture || !p.isDown) return;
      if (this.touches.size >= 2 && this.gesture.pinch > 0) {
        const old = [...this.touches.values()];
        const midOld = { x: (old[0].x + old[1].x) / 2, y: (old[0].y + old[1].y) / 2 };
        this.touches.set(p.id, { x: p.x, y: p.y });
        const [a, b] = [...this.touches.values()];
        const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
        const z = this.gesture.zoom * (Math.hypot(a.x - b.x, a.y - b.y) / this.gesture.pinch);
        // Сдвиг пальцев двигает карту, разведение — масштабирует вокруг середины
        this.pan(mid.x - midOld.x, mid.y - midOld.y);
        this.zoomAt(mid.x, mid.y, z);
        return;
      }
      this.touches.set(p.id, { x: p.x, y: p.y });
      if (!this.gesture.moved && Math.hypot(p.x - this.gesture.x, p.y - this.gesture.y) < 8 * this.px) return;
      this.gesture.moved = true;
      this.pan(p.x - prev.x, p.y - prev.y);
    });
    const up = (p: Phaser.Input.Pointer) => {
      if (!this.touches.has(p.id)) return;
      this.touches.delete(p.id);
      if (this.touches.size > 0) return;
      const g = this.gesture;
      this.gesture = null;
      if (g && !g.moved) this.pick(...this.toWorld(p.x, p.y));
      else this.lookAround();
    };
    this.input.on('pointerup', up);
    this.input.on('pointerupoutside', up);
    this.input.on('wheel', (p: Phaser.Input.Pointer, _o: unknown, _dx: number, dy: number) => {
      this.zoomAt(p.x, p.y, this.view.zoom * Math.exp(-dy * 0.0015));
    });
  }

  /** Камера рисует только видимую часть: то, что под нижним листом, в кадр не считается */
  private fitViewport(): void {
    const cam = this.cameras.main;
    const { width: w, height: h } = this.scale;
    const vh = Math.max(80, h - this.covered * this.px);
    if (cam.width !== w || cam.height !== vh) {
      // Верх карты остаётся на месте — лист наезжает снизу
      const top = this.view.cy - cam.height / 2 / this.view.zoom;
      cam.setViewport(0, 0, w, vh);
      this.view.cy = top + vh / 2 / this.view.zoom;
    }
    this.applyView();
  }

  /** Нижний лист открылся или закрылся: сколько CSS-пикселей карты он теперь закрывает */
  setCovered(css: number): void {
    this.covered = Math.max(0, css);
    if (!this.highlight) return; // сцена ещё не создана — применится при создании
    this.fitViewport();
    if (this.selectedPlace) this.reveal(this.selectedPlace.rect);
    else if (this.selected?.visible) this.reveal({ x: this.selected.pos.x - 20, y: this.selected.pos.y - 60, w: 40, h: 70 });
  }

  private toWorld(sx: number, sy: number): [number, number] {
    const cam = this.cameras.main;
    return [this.view.cx + (sx - cam.width / 2) / this.view.zoom, this.view.cy + (sy - cam.height / 2) / this.view.zoom];
  }

  private pan(dx: number, dy: number): void {
    this.view.cx -= dx / this.view.zoom;
    this.view.cy -= dy / this.view.zoom;
    this.applyView();
  }

  /** Масштаб вокруг точки экрана: то, что под пальцем, остаётся под пальцем */
  private zoomAt(sx: number, sy: number, zoom: number): void {
    const [lo, hi] = this.zoomLimits();
    const z = Phaser.Math.Clamp(zoom, lo, hi);
    const [wx, wy] = this.toWorld(sx, sy);
    const cam = this.cameras.main;
    this.view.zoom = z;
    this.view.auto = false;
    this.view.cx = wx - (sx - cam.width / 2) / z;
    this.view.cy = wy - (sy - cam.height / 2) / z;
    this.applyView();
    // Колесо и щипок тоже сдвигают кадр — панель и кнопка района должны знать, где мы
    this.lookAround();
  }

  /** Кнопки +/−: масштаб вокруг центра экрана; «вся улица» — вернуть исходный вид */
  zoomBy(factor: number): void {
    const cam = this.cameras.main;
    this.zoomAt(cam.width / 2, cam.height / 2, this.view.zoom * factor);
  }

  fitView(): void {
    const [lo] = this.zoomLimits();
    // Повторное нажатие на «вся улица», когда масштаб уже исходный, — показать улицу целиком
    const base = this.baseZoom();
    this.view.zoom = Math.abs(this.view.zoom - base) < 0.01 ? lo : base;
    this.view.auto = this.view.zoom === base;
    this.view.cx = DISTRICT_X[this.focus] + (this.view.zoom === base && !this.hooks.wide() ? KLENOVAYA_WIDTH / 2 : WORLD.width / 2);
    // Самый мелкий масштаб — весь город целиком
    if (this.view.zoom === lo) this.view.cx = this.cityWidth / 2;
    this.applyView();
  }

  private applyView(): void {
    const cam = this.cameras.main;
    const v = this.view;
    const [lo, hi] = this.zoomLimits();
    v.zoom = Phaser.Math.Clamp(v.zoom, lo, hi);
    const vw = cam.width / v.zoom;
    const vh = cam.height / v.zoom;
    const b = this.bounds;
    v.cx = vw >= b.right - b.left ? this.cityWidth / 2 : Phaser.Math.Clamp(v.cx, b.left + vw / 2, b.right - vw / 2);
    v.cy = vh >= b.bottom - b.top ? (b.top + b.bottom) / 2 : Phaser.Math.Clamp(v.cy, b.top + vh / 2, b.bottom - vh / 2);
    cam.setZoom(v.zoom);
    cam.centerOn(v.cx, v.cy);
    // Подписи не мельче ~11 px на экране
    const k = Math.max(1, (0.62 * this.px) / v.zoom);
    for (const l of this.labels) l.setScale(k);
    this.neighbor?.follow(cam, v);
    this.hooks.sky?.follow(cam, v.cx, v.cy, v.zoom);
  }

  /** Прокрутить карту так, чтобы прямоугольник был в кадре (если уже виден — не трогаем) */
  private reveal(r: { x: number; y: number; w: number; h: number }): void {
    if (this.host) {
      this.host.reveal({ ...r, x: r.x + this.offset });
      return;
    }
    const cam = this.cameras.main;
    const v = this.view;
    const vw = cam.width / v.zoom;
    const vh = cam.height / v.zoom;
    const inX = r.x >= v.cx - vw / 2 && r.x + r.w <= v.cx + vw / 2;
    const inY = r.y >= v.cy - vh / 2 && r.y + r.h <= v.cy + vh / 2;
    if (inX && inY) return;
    v.cx = r.x + r.w / 2;
    v.cy = r.y + r.h / 2;
    this.applyView();
  }

  update(time: number, delta: number): void {
    const realSeconds = Math.min(delta, 250) / 1000;
    // Время ведёт главная сцена: сосед только рисует свой район
    if (!this.host) this.hooks.city.advance(realSeconds * GAME_MINUTES_PER_SECOND * this.hooks.getSpeed());
    this.handleEvents();
    // Другие точки живут без своей картинки: их события не копятся, банкротство общее.
    // У соседа на карте своя сцена — его события разбирает она
    for (const other of this.host ? [] : this.hooks.city.points) {
      if (other === this.hooks.sim || other === this.neighbor?.hooks.sim) continue;
      // Своя другая точка на этой же карте (пекарня): продажи видны над её крыльцом
      const here = other.district === this.district;
      for (const e of other.drainEvents()) {
        if (e.type === 'bankrupt') this.hooks.onBankrupt();
        else if (here && e.type === 'sale') {
          sound.sale();
          const c = this.at(other.shopId).rect;
          this.float(c.x + c.w / 2, c.y + Math.min(c.h - 70, 30), `+${formatMoney(e.price)}`, '#2e8b57', 24);
        }
      }
    }
    this.drawCafe();
    this.drawCivic();
    this.drawNight();
    // Животные и погода живут в реальном времени, но замирают на паузе и не носятся на ускорении
    const live = realSeconds * Math.min(this.hooks.getSpeed(), 1.5);
    this.drawSky(time, live);
    this.drawPeople(time);
    this.animals.update(live, {
      residents: this.hooks.sim.residents,
      night: darkness(this.hooks.sim.minute) / MAX_DARK,
      rain: this.fxKind() === 'rain',
      snow: this.fxKind() === 'snow',
      trees: this.treeBases,
    });
    this.traffic.update(realSeconds * this.hooks.getSpeed(), this.hooks.sim.minute);
    this.borders.update(realSeconds * this.hooks.getSpeed(), this.hooks.sim.minute);
    this.updateSound();
    if (!this.host) this.hooks.onFrame();
  }

  /** Снять выбор без сообщения панели: выбрали что-то в другом районе */
  quiet(): void {
    if (!this.highlight) return;
    this.selected = null;
    this.selectedPlace = null;
    this.highlight.clear();
  }

  select(resident: Resident | null): void {
    this.selected = resident;
    if (resident) this.selectPlace(null, false);
    this.hooks.onSelect(resident);
  }

  selectPlace(p: Place | null, notify = true, reveal = true): void {
    this.selectedPlace = p;
    const g = this.highlight;
    g.clear();
    if (p && p.kind !== 'park') {
      const r = p.rect;
      g.lineStyle(6, 0xffffff, 0.95);
      g.strokeRoundedRect(r.x - 4, r.y - 4, r.w + 8, r.h + 8, 10);
      g.lineStyle(3, COLORS.outline, 1);
      g.strokeRoundedRect(r.x - 6, r.y - 6, r.w + 12, r.h + 12, 12);
    }
    if (p && reveal) this.reveal(p.rect);
    if (notify) {
      if (p) this.selected = null;
      this.hooks.onPlace(p);
    }
  }

  private pick(x: number, y: number): void {
    // Нажали в соседнем районе: выбор там, здесь — снять
    const n = this.neighbor;
    if (n && x > WORLD.width + BORDER.side / 2) {
      this.quiet();
      n.pick(x - n.offset, y);
      return;
    }
    n?.quiet();
    let best: Resident | null = null;
    // Палец толще курсора: на мелком масштабе радиус попадания больше
    let bestDist = Math.max(26, (20 * this.px) / this.view.zoom);
    for (const r of this.hooks.sim.residents) {
      if (!r.visible) continue;
      // Житель нарисован вверх от стоп — целимся в середину фигуры
      const d = Math.hypot(r.pos.x - x, r.pos.y - 18 - y);
      if (d < bestDist) {
        best = r;
        bestDist = d;
      }
    }
    for (const g of this.guestSpots) {
      const d = Math.hypot(g.x - x, g.y - y);
      if (d < Math.min(bestDist, 10)) {
        best = g.r;
        bestDist = d;
      }
    }
    if (best) {
      this.select(best);
      return;
    }
    // Мимо жителей — может, в здание или сквер
    const hit = this.places.find((p) => x >= p.rect.x && x <= p.rect.x + p.rect.w && y >= p.rect.y && y <= p.rect.y + p.rect.h);
    if (hit) {
      this.selectPlace(hit === this.selectedPlace ? null : hit);
      return;
    }
    if (this.selectedPlace) this.selectPlace(null);
    else this.select(null);
  }

  private handleEvents(): void {
    const sim = this.hooks.sim;
    for (const e of sim.drainEvents()) {
      if (e.type === 'sale') {
        this.hooks.onSale?.(e);
        sound.sale();
        // Купил кофе — выходит со стаканчиком (в зале допивает на месте, но стакан с собой тоже бывает)
        if (sim.cafe.menu.find((m) => m.id === e.itemId)?.kind === 'coffee') this.walkers[e.residentId].coffeeUntil = sim.time + COFFEE_MINUTES;
        if (sim.cafe.menu.find((m) => m.id === e.itemId)?.kind === 'coffee' && Math.random() < 0.3) sound.play('sfx-coffee', 0.6);
        const c = this.at(sim.shopId).rect;
        this.float(c.x + c.w / 2, c.y + Math.min(c.h - 70, 30), `+${formatMoney(e.price)}`, '#2e8b57', 24);
      } else if (e.type === 'reject') {
        const r = sim.residents[e.residentId];
        if (!r.visible) continue;
        const want = r.decision?.want ?? 'coffee';
        const text = e.reason === 'not-open' ? tr`хочет ${WANT_LABEL[want]}` : REASON_SHORT[e.reason];
        // Не нашёл в меню — значок того, чего хотел, перечёркнутый; иначе — значок причины, если он есть
        const icon = e.reason === 'no-item' ? WANT_ICON[want] : REASON_ICON[e.reason];
        if (icon && this.textures.exists(`icon-${icon}`)) this.floatIcon(r.pos.x, r.pos.y - 60, `icon-${icon}`, text, e.reason === 'no-item');
        else this.float(r.pos.x, r.pos.y - 52, text, e.reason === 'not-open' ? '#5b6270' : '#c0392b', 18);
      } else if (e.type === 'aware') {
        const r = sim.residents[e.residentId];
        if (r.visible) this.float(r.pos.x, r.pos.y - 52, e.source === 'walk' ? L('заметил заведение') : L('узнал о заведении'), '#2f6fb0', 16);
      } else if (this.host) {
        // День, шаги и банкротство — общие для города: о них сообщает главная сцена
        continue;
      } else if (e.type === 'step') {
        const c = this.at(sim.shopId).rect;
        this.float(c.x + c.w / 2, c.y - 10, `✓ ${FIRST_STEPS.find((s) => s.id === e.id)?.title ?? ''}`, '#2e8b57', 20);
        this.hooks.onStep?.(e.id);
      } else if (e.type === 'day') {
        this.hooks.onDayEnd();
      } else if (e.type === 'rival' && sim.rival) {
        const c = this.at(sim.rival.placeId).rect;
        this.float(c.x + c.w / 2, c.y + 40, e.what === 'open' ? L('Открылся конкурент') : L('У конкурента акция'), '#c0392b', 22);
      } else if (e.type === 'bankrupt') {
        this.hooks.onBankrupt();
      }
    }
  }

  private wasOpen = false;
  private wasBroken = false;

  /** Звук улицы по времени суток и погоде; дверь утром и поломка — по смене состояния */
  private updateSound(): void {
    const sim = this.hooks.sim;
    if (!this.host) sound.update(sim.minute, sim.weather.kind === 'rain', sim.effects.some((e) => e.type === 'boost' && e.day === sim.today));
    const open = sim.cafe.opened && sim.cafe.isOpenAt(sim.minute);
    if (open && !this.wasOpen) sound.play('sfx-door', 0.7);
    this.wasOpen = open;
    const broken = sim.effects.some((e) => e.type === 'broken' && sim.time < e.until);
    if (broken && !this.wasBroken) sound.play('sfx-broken', 0.8);
    this.wasBroken = broken;
  }

  /** Всплывающая подпись: поднимается и тает за ~1,5 с реального времени */
  private floats = 0;

  private float(x: number, y: number, text: string, color: string, size: number): void {
    // На высокой скорости событий много — не заваливаем экран надписями
    if (this.floats >= 8) return;
    this.floats++;
    // На мелком масштабе подпись крупнее в мире, чтобы на экране оставалась читаемой (~12 px)
    const px = Math.round(Math.max(size, (13 * this.px) / this.view.zoom));
    const t = this.add
      .text(x, y, text, {
        fontFamily: FONT,
        fontSize: `${px}px`,
        fontStyle: 'bold',
        color,
        stroke: '#ffffff',
        strokeThickness: Math.round(px / 3.2),
      })
      .setOrigin(0.5)
      .setResolution(2)
      .setDepth(DEPTH.floats);
    this.tweens.add({
      targets: t,
      y: y - 40,
      alpha: 0,
      duration: 1500,
      ease: 'Cubic.easeOut',
      onComplete: () => {
        t.destroy();
        this.floats--;
      },
    });
  }

  /** Значок над жителем: иконка в белом кружке и короткая подпись под ним, всплывает и тает */
  private floatIcon(x: number, y: number, key: string, text: string, cross: boolean): void {
    if (this.floats >= 8) return;
    this.floats++;
    // Значок ~30 px на экране при любом масштабе
    const s = Math.max(24, (30 * this.px) / this.view.zoom);
    const g = this.add.graphics();
    g.fillStyle(0xffffff, 0.95).fillCircle(0, 0, s * 0.62);
    g.lineStyle(Math.max(1.5, s * 0.06), 0xc0392b, 1).strokeCircle(0, 0, s * 0.62);
    const img = this.add.image(0, 0, key).setDisplaySize(s * 0.86, s * 0.86);
    const parts: Phaser.GameObjects.GameObject[] = [g, img];
    if (cross) {
      const c = this.add.graphics();
      c.lineStyle(Math.max(2, s * 0.09), 0xc0392b, 1).lineBetween(-s * 0.44, s * 0.44, s * 0.44, -s * 0.44);
      parts.push(c);
    }
    const px = Math.round(Math.max(12, (11 * this.px) / this.view.zoom));
    const label = this.add
      .text(0, s * 0.62 + px * 0.75, text, { fontFamily: FONT, fontSize: `${px}px`, fontStyle: 'bold', color: '#c0392b', stroke: '#ffffff', strokeThickness: Math.round(px / 3.2) })
      .setOrigin(0.5)
      .setResolution(2);
    parts.push(label);
    const box = this.add.container(x, y, parts).setDepth(DEPTH.floats);
    this.tweens.add({
      targets: box,
      y: y - 36,
      alpha: 0,
      delay: 600,
      duration: 1500,
      ease: 'Cubic.easeIn',
      onComplete: () => {
        box.destroy();
        this.floats--;
      },
    });
  }

  /** Улучшения мэрии на карте: готовое и заборчики стройки */
  private civic = new Map<ProjectId, { done: Phaser.GameObjects.Image[]; fence: Phaser.GameObjects.Image[] }>();

  private drawCivic(): void {
    const c = this.hooks.sim.mayor;
    for (const [id, layer] of this.civic) {
      const done = c.done.some((d) => d.id === id);
      const building = c.build?.id === id;
      for (const img of layer.done) if (img.visible !== done) img.setVisible(done);
      for (const img of layer.fence) if (img.visible !== building) img.setVisible(building);
    }
  }

  /** Куда сейчас поставлены вещи у входа: место точки */
  private frontAt = '';

  private placeFrontProps(mineId: string | null): void {
    const id = mineId ?? (this.district === 'delovoy' ? 'bistro' : 'cafe');
    if (id === this.frontAt) return;
    this.frontAt = id;
    const c = this.at(id);
    const base = c.rect.y + c.rect.h;
    this.menuBoard.setPosition(c.rect.x + 226, base + 34).setDepth(base + 34);
    this.terrace.setPosition(c.rect.x + 102, base + 23).setDepth(base + 0.2);
    this.veranda.setPosition(c.rect.x + 92, base + 44).setDepth(base + 44);
    this.noCoffee.setPosition(c.rect.x + 174, base + 6).setDepth(base + 0.4);
  }

  private drawCafe(): void {
    const sim = this.hooks.sim;
    const { cafe } = sim;
    const open = cafe.isOpenAt(sim.minute);
    const mineId = cafe.opened ? sim.shopId : null;
    const rival = sim.rival && sim.cafe.opened && sim.today >= sim.rival.opensDay ? sim.rival : null;
    for (const shop of this.shops) {
      const art = PREMISES_ART[shop.place.id];
      // Чья это точка: главная карты или другая своя в этом районе (пекарня)
      const owner = this.hooks.city.points.find((s) => s.district === this.district && s.cafe.opened && s.shopId === shop.place.id) ?? null;
      const mine = shop.place.id === mineId || owner !== null;
      const ownCafe = owner?.cafe ?? cafe;
      const ownOpen = owner ? owner.cafe.isOpenAt(owner.minute) : open;
      // Новое заведение в свободном помещении (slot.ts) — свой фасад, по виду заведения
      const nc = sim.newcomer && sim.cafe.opened && sim.newcomer.placeId === shop.place.id ? sim.newcomer : null;
      const held = !mine && !nc && sim.slot?.state === 'held' && sim.slotPlace === shop.place.id;
      // Второй зал — та же точка: подпись кафе, открыто вместе с ним
      const annex = !mine && sim.annexed && sim.slotPlace === shop.place.id;
      const theirs = rival?.placeId === shop.place.id || nc !== null;
      const them = nc ?? rival;
      const theirsOpen = theirs && them!.isOpen(sim.today, sim.minute);
      const ncFrame = nc ? `building-newcomer-${nc.newcomer}` : null;
      // Своя точка переехала сюда — фасад «кафе/бистро в этом помещении»
      const movedHere = mine && (owner ?? sim) === sim && sim.site === shop.place.id && art.moved ? art.moved : null;
      const frame = ncFrame ?? movedHere ?? (theirs ? art.rival : mine ? art.open : art.rent);
      if (shop.sprite.frame.name !== frame || shop.sprite.texture.key !== textureOf(frame)) shop.sprite.setTexture(textureOf(frame), frame);
      const lights = this.windowLights.find((w) => w.place === shop.place)?.image;
      const lightFrame = ncFrame ? `${ncFrame}-lights` : movedHere ? `${movedHere}-lights` : theirs ? `${art.rival}-lights` : art.lights;
      if (lights && lights.frame.name !== lightFrame) lights.setTexture(textureOf(lightFrame), lightFrame);
      // До открытия подписаны оба помещения; после — своё и конкурент
      // Сдаётся только то, что можно снять в этом районе (киоск в квартале займёт сеть)
      const bakeryFree = shop.place.id === PREMISES.bakery.placeId && this.hooks.city.unlocked && !owner && !nc && this.district === PREMISES.bakery.district;
      const rentable = (!cafe.opened && PREMISES[shop.place.id as PremisesId]?.district === this.district) || bakeryFree;
      // Свободная пекарня — с приглашением и ценой, чтобы её было видно с карты
      const name = mine ? ownCafe.title : annex ? tr`${verbatim(cafe.title)} · второй зал` : theirs ? them!.t.name : held ? L('🔑 Держишь за\u00a0собой') : bakeryFree ? L('🥐 Сдаётся под пекарню') : rentable ? L('Сдаётся') : '';
      const opening = owner ? owner.grandOpening : sim.grandOpening;
      const status = mine ? (ownOpen ? (opening ? L('🎀 открытие!') : L('открыто')) : L('закрыто')) : theirs ? tr`конкурент · ${theirsOpen ? L('открыто') : L('закрыто')}` : bakeryFree ? tr`открыть · ${formatMoney(PREMISES.bakery.openingCost)}` : rentable ? shop.place.name : '';
      shop.name.setText(name).setVisible(name !== '');
      shop.status.setText(annex ? (open ? L('открыто') : L('закрыто')) : status).setVisible(annex || status !== '');
      shop.status.setColor((mine && ownOpen) || (annex && open) ? '#2e8b57' : theirs ? '#c0392b' : bakeryFree ? '#c75a2e' : '#6b7080');
      if (held && !bakeryFree) shop.status.setText(tr`${formatMoney(sim.slot?.hold ?? 0)} в\u00a0день`).setVisible(true);
      // Подпись не уезжает за левый край карты, даже когда длинная
      const x0 = shop.sprite.x;
      const half = Math.max(shop.name.displayWidth, shop.status.displayWidth) / 2 + 6;
      shop.name.setX(Math.max(x0, half));
      shop.status.setX(Math.max(x0, half));
    }
    const hall = mineId !== null && (HALLS.has(mineId) || sim.site === mineId);
    // Доска меню, скамейка, веранда и «нет кофе» стоят у своей точки (после переезда — у нового адреса)
    this.placeFrontProps(mineId);
    this.menuBoard.setVisible(hall);
    const veranda = sim.verandaOpen && sim.cafe.opened;
    this.veranda.setVisible(veranda);
    this.terrace.setVisible(!veranda && (hall || rival?.placeId === 'cafe'));
    const broken = sim.effects.some((e) => e.type === 'broken' && !e.slow && sim.time < e.until);
    this.noCoffee.setVisible(hall && broken);
    this.kioskAwning?.setVisible(mineId === 'kiosk' && cafe.has('awning'));
    this.tent.setVisible(sim.effects.some((e) => e.type === 'boost' && e.day === sim.today));

    // Гости в витринах; когда закрыто — свет в окнах погашен
    const g = this.guests;
    g.clear();
    this.guestSpots = [];
    for (const s of this.guestSprites) s.setVisible(false);
    if (!mineId) return;
    const r = this.at(mineId).rect;
    if (!open) {
      g.fillStyle(0x4a5563, 0.7);
      // У нового адреса (переезд) окна нарисованы на фасаде вместе со светом — гасить нечего
      const windows = sim.site
        ? []
        : mineId === 'bistro'
          ? [...BISTRO_WINDOWS, BISTRO_DOOR_GLASS]
          : hall
            ? [...CAFE_WINDOWS, CAFE_DOOR_GLASS]
            : PREMISES_ART[mineId].windows;
      for (const w of windows) g.fillRect(r.x + w.x, r.y + w.y, w.w, w.h);
      return;
    }
    if (!hall || sim.site) return; // в киоске не сидят; у нового адреса гостей в окнах не рисуем
    // Места у окна парами: двое за столиком смотрят друг на друга
    const spots: { x: number; y: number; flip: boolean }[] = [];
    for (const w of mineId === 'bistro' ? BISTRO_WINDOWS : CAFE_WINDOWS) {
      const pairs = Math.max(1, Math.floor((w.w - 6) / 30));
      const step = (w.w - 6) / pairs;
      for (let i = 0; i < pairs; i++) {
        const cx = r.x + w.x + 3 + step * (i + 0.5);
        const sill = r.y + w.y + w.h - 3;
        spots.push({ x: cx - 7, y: sill, flip: false }, { x: cx + 7, y: sill, flip: true });
      }
    }
    let n = 0;
    for (const res of this.hooks.sim.residents) {
      if (res.placeId !== mineId || res.walking || n >= spots.length) continue;
      const { x, y, flip } = spots[n];
      const sprite = (this.guestSprites[n] ??= this.add.image(0, 0, 'people', personFrame(res.kind, 'right', 0)));
      n += 1;
      // По пояс: нижняя часть спрайта срезана и прячется за подоконником
      const scale = GUEST_SCALE / ART_SCALE;
      sprite
        .setTexture(...walkerFrame(res.kind, heroOf(res.name), 'right', 0))
        .setScale(scale)
        .setFlipX(flip)
        // За стеклом: чуть теплее и темнее, чем на улице
        .setTint(0xf0dcc0)
        .setOrigin(0.5, 0)
        .setDepth(g.depth - 0.1)
        .setVisible(true);
      const fh = sprite.frame.height;
      sprite.setCrop(0, 0, sprite.frame.width, fh * GUEST_SHOW);
      sprite.setPosition(x, y - fh * GUEST_SHOW * scale);
      const head = y - fh * GUEST_SHOW * scale + 6;
      if (res === this.selected) {
        g.lineStyle(2, COLORS.outline, 1);
        g.strokeCircle(x, head + 4, 10);
      }
      this.guestSpots.push({ r: res, x, y: head + 4 });
    }
  }

  /** Вечером город темнеет, в окнах загорается свет */
  private drawNight(): void {
    const sim = this.hooks.sim;
    const minute = sim.minute;
    const dark = darkness(minute);
    this.night.clear();
    if (dark > 0) {
      this.night.fillStyle(NIGHT_COLOR, dark);
      // С запасом: ночь накрывает и дальние кварталы за границами района
      // У соседа — только его часть карты: над Кленовой уже темнеет главная сцена
      const left = this.host ? 0 : VIEW.left - 2000;
      this.night.fillRect(left, VIEW.top - 2000, VIEW.right + 2000 - left, VIEW.bottom - VIEW.top + 4000);
    }
    const k = dark / MAX_DARK;
    const h = minute / 60;
    for (const pool of this.pools) pool.setAlpha(k).setVisible(k > 0.01);
    for (const { place: p, image } of this.spills) {
      const open =
        p.kind === 'shop'
          ? h >= 8 && h < 22
          : (sim.cafe.opened && p.id === sim.shopId && sim.cafe.isOpenAt(minute)) || sim.rivals.some((r) => r.placeId === p.id && r.isOpen(sim.today, minute));
      const a = open ? k : 0;
      image.setAlpha(a).setVisible(a > 0.01);
    }
    for (const { place: p, image } of this.windowLights) {
      let on = 0;
      if (p.kind === 'cafe')
        on = sim.cafe.opened && p.id === sim.shopId ? (sim.cafe.isOpenAt(minute) ? 1 : 0) : sim.rival?.placeId === p.id && sim.rival.isOpen(sim.today, minute) ? 1 : 0;
      else if (p.kind === 'home') on = h >= 17 || h < 1 || (h >= 5 && h < 8) ? 1 : 0.15;
      else if (p.kind === 'office') on = h >= 7 && h < 21 ? 1 : 0.1;
      else if (p.kind === 'shop') on = h >= 8 && h < 22 ? 1 : 0;
      else if (p.kind === 'school') on = h >= 8 && h < 18 ? 1 : 0;
      else if (p.kind === 'vacant') {
        // Помещение на Садовой: свет, когда там твоя пекарня и она открыта
        const bakery = this.hooks.city.points.find((s) => s.district === this.district && s.cafe.opened && s.shopId === p.id);
        const nc = sim.cafe.opened && sim.newcomer?.placeId === p.id && sim.newcomer.isOpen(sim.today, minute);
        const annex = sim.annexed && sim.slotPlace === p.id && sim.cafe.isOpenAt(minute);
        on = (bakery && bakery.cafe.isOpenAt(minute)) || nc || annex ? 1 : 0;
      }
      else on = 1;
      image.setAlpha(k * on).setVisible(k * on > 0.01);
    }
  }

  /** Погода для картинки. ?weather=snow|rain|cloudy|hot|sunny и ?wind=0|1|2 — посмотреть без ожидания */
  private fxKind(): FxKind {
    return WEATHER_OVERRIDE.kind ?? this.hooks.sim.weather.kind;
  }

  private fxWind(): WindLevel {
    return WEATHER_OVERRIDE.wind ?? this.hooks.sim.weather.wind ?? 0;
  }

  /** Погода: оттенок, дождь, снег, листья и качание деревьев */
  private drawSky(time: number, dt: number): void {
    const cam = this.cameras.main;
    const wind = this.fxWind();
    // Туман и погода — одним слоем над всем городом (sky.ts): их ведёт главная сцена
    if (!this.host && this.hooks.sky) {
      const b = this.bounds;
      this.hooks.sky.draw(dt, time, this.fxKind(), wind, this.px / cam.zoom, new Phaser.Geom.Rectangle(b.left, b.top, b.right - b.left, b.bottom - b.top), this.hooks.sim.holiday, {
        color: NIGHT_COLOR,
        alpha: darkness(this.hooks.sim.minute),
      });
    }
    const amp = [0.006, 0.016, 0.035][wind];
    for (const t of this.trees) t.img.setRotation(Math.sin(time / (wind === 2 ? 520 : 900) + t.phase) * amp + (wind === 2 ? amp * 0.4 : 0));
  }

  private label(x: number, y: number, text: string, size: number, bold: boolean): Phaser.GameObjects.Text {
    const t = this.add
      .text(x, y, text, {
        fontFamily: FONT,
        fontSize: `${size}px`,
        fontStyle: bold ? 'bold' : 'normal',
        color: COLORS.label,
        align: 'center',
        backgroundColor: 'rgba(251, 249, 244, 0.88)',
        padding: { x: 8, y: 3 },
      })
      .setOrigin(0.5)
      .setResolution(2)
      .setDepth(DEPTH.labels);
    t.setScale(Math.max(1, (0.62 * this.px) / this.view.zoom));
    this.labels.push(t);
    return t;
  }

  /** Жители: спрайт по направлению движения, 4 кадра шага, стоя — кадр «стоит» */
  private drawPeople(time: number): void {
    const sim = this.hooks.sim;
    sim.residents.forEach((r, i) => {
      const w = this.walkers[i];
      const s = w.sprite;
      s.setVisible(r.visible);
      if (!r.visible) w.acc.setVisible(false);
      if (!r.visible) {
        if (r.placeId === 'shop') w.inShop = true;
        w.lastX = r.pos.x;
        w.lastY = r.pos.y;
        return;
      }
      const dx = r.pos.x - w.lastX;
      const dy = r.pos.y - w.lastY;
      if (Math.abs(dx) + Math.abs(dy) > 0.01) {
        if (Math.abs(dx) > Math.abs(dy)) {
          w.facing = 'right';
          w.flip = dx < 0;
        } else {
          w.facing = dy > 0 ? 'down' : 'up';
          w.flip = false;
        }
      }
      w.lastX = r.pos.x;
      w.lastY = r.pos.y;
      // Шаг — 8 кадров в секунду реального времени, у каждого жителя свой сдвиг
      const phase = r.walking && this.hooks.getSpeed() > 0 ? 1 + (Math.floor(time / 125 + i * 0.37) % 4) : 0;
      const [tex, frame] = walkerFrame(r.kind, w.hero, w.facing, phase);
      (w.hero ? s.setTexture(tex, frame) : s.setFrame(frame))
        .setFlipX(w.flip)
        .setPosition(r.pos.x, r.pos.y)
        .setDepth(r.pos.y);
      // Аксессуар: что в руках сейчас, иначе — то, что носит этот тип жителя
      if (r.placeId === 'shop' && !r.walking) w.inShop = true;
      else if (w.inShop && r.walking) {
        w.inShop = false;
        w.bagUntil = sim.time + BAG_MINUTES;
      }
      const acc: Accessory | undefined =
        sim.time < w.coffeeUntil ? 'coffee' : sim.time < w.bagUntil ? 'shopping-bag' : w.hero ? undefined : KIND_ACCESSORY[r.kind];
      if (acc) {
        // Покачивается в такт шагу: на шагах 1 и 3 чуть выше
        const bob = phase % 2 === 1 ? -0.7 : 0;
        w.acc
          .setFrame(`acc-${acc}-${w.facing}`)
          .setFlipX(w.flip)
          .setPosition(r.pos.x, r.pos.y + bob)
          .setDepth(r.pos.y + 0.01)
          .setVisible(true);
      } else w.acc.setVisible(false);
    });

    // Знакомые лица: звёздочка над головой — золотая у постоянных
    const f = this.faces;
    f.clear();
    for (const reg of sim.regulars) {
      const r = sim.residents[reg.residentId];
      if (!r.visible) continue;
      drawStar(f, r.pos.x, r.pos.y - 56, reg.status === 'regular' ? 0xf2b33d : 0xffffff);
    }

    // Выбранный житель: кольцо у ног и маршрут
    const g = this.marks;
    g.clear();
    const lessonId = this.hooks.lessonWalker?.();
    const sel = lessonId === undefined ? this.selected : this.hooks.sim.residents[lessonId];
    if (!sel?.visible) return;
    g.setDepth(sel.pos.y - 0.1);
    if (sel.walking && sel.path.length > 0) {
      const trace = (width: number, color: number, alpha: number) => {
        g.lineStyle(width, color, alpha);
        g.beginPath();
        g.moveTo(sel.pos.x, sel.pos.y);
        for (const p of sel.path) g.lineTo(p.x, p.y);
        g.strokePath();
      };
      if (lessonId === undefined) trace(3, COLORS.path, 0.35);
      else {
        trace(8, 0xfff4da, 0.95);
        trace(4, 0xb04a27, 1);
        const end = sel.path[sel.path.length - 1];
        g.fillStyle(0xfff4da).fillCircle(end.x, end.y, 9);
        g.fillStyle(0xb04a27).fillCircle(end.x, end.y, 6);
      }
    }
    g.lineStyle(3, 0xffffff, 1);
    g.strokeEllipse(sel.pos.x, sel.pos.y, 34, 14);
    g.lineStyle(2, COLORS.outline, 1);
    g.strokeEllipse(sel.pos.x, sel.pos.y, 38, 17);
  }

  /** Земля: клетки 40 × 40 запекаются в одну текстуру при старте */
  private drawGround(): void {
    const S = ART_SCALE;
    const cols = Math.ceil((WORLD.width + GRID.offsetX) / GRID.size);
    // Клетки лежат на сетке мира: полоса над миром начинается с целой клетки, а не с MAP.top
    // Земля начинается с края мира: выше — лес (borders.ts), Кленовая кончается у метро
    const top = 0;
    const rows = Math.ceil((MAP.top + MAP.height - top) / GRID.size);
    // Земля района запекается один раз: при повторном переходе берём готовую
    const key = `ground-map-${this.district}`;
    if (this.textures.exists(key)) {
      this.add.image(0, top, key).setOrigin(0).setScale(1 / S).setDepth(DEPTH.ground);
      return;
    }
    // Register the finished surface once. createCanvas + refresh uploads
    // the full blank ground first, blocking input during scene startup.
    const surface = document.createElement('canvas');
    surface.width = WORLD.width * S;
    surface.height = rows * GRID.size * S;
    const ctx = surface.getContext('2d', { willReadFrequently: true });
    if (!ctx) return;
    const cells: Cell[] = [];
    for (let row = 0; row < rows; row++)
      for (let col = 0; col < cols; col++) cells.push({ x: col * GRID.size - GRID.offsetX, y: row * GRID.size, size: GRID.size });
    // Полоса над миром продолжает верхний ряд клеток (улица уходит за край)
    const district = this.district;
    paintGround(this, ctx, S, cells, (x, y) => groundTile(x, Math.max(0, y + top), district));
    if (district === 'delovoy') paintPlaza(ctx, S);
    if (!this.textures.addCanvas(key, surface)) return;
    this.add.image(0, top, key).setOrigin(0).setScale(1 / S).setDepth(DEPTH.ground);
  }

  private drawBuildings(): void {
    for (const p of this.places) {
      const sprite = SPRITES[this.district][p.id];
      // Названия домов не висят на крышах: нажми на здание — название и жильцы будут в панели
      if (!sprite) continue;
      const base = p.rect.y + p.rect.h;
      // Здание стоит цоколем на основании, по центру своего места
      const cx = p.rect.x + p.rect.w / 2;
      const img = this.add
        .image(cx, base + BASE_SHIFT, textureOf(sprite), sprite)
        .setOrigin(0.5, 1)
        .setScale(1 / ART_SCALE)
        .setDepth(base);
      const art = PREMISES_ART[p.id];
      if (art) this.shops.push({ place: p, sprite: img } as Shop);
      if (p.id === 'kiosk') {
        this.kioskAwning = this.add
          .image(cx, base + BASE_SHIFT, textureOf('building-kiosk-awning'), 'building-kiosk-awning')
          .setOrigin(0.5, 1)
          .setScale(1 / ART_SCALE)
          .setDepth(base + 0.3)
          .setVisible(false);
      }
      const lightFrame = art ? art.lights : `${sprite}-lights`;
      const light = this.add
        .image(cx, base + BASE_SHIFT, textureOf(lightFrame), lightFrame)
        .setOrigin(0.5, 1)
        .setScale(1 / ART_SCALE)
        .setDepth(DEPTH.lights)
        .setVisible(false);
      this.windowLights.push({ place: p, image: light });
    }
  }

  /** Свет поверх ночной улицы: мягкое пятно с центром в точке */
  private light(frame: string, x: number, y: number): Phaser.GameObjects.Image {
    return this.add
      .image(x, y, textureOf(frame), frame)
      .setScale(1 / ART_SCALE)
      .setDepth(DEPTH.lights)
      .setVisible(false);
  }

  private prop(name: string, x: number, y: number): Phaser.GameObjects.Image {
    const frame = seasonal(name);
    return this.add
      .image(x, y, textureOf(frame), frame)
      .setOrigin(0.5, 1)
      .setScale(1 / ART_SCALE)
      .setDepth(y);
  }
}

/** Кто что носит всегда; стаканчик и пакет — на время */
const KIND_ACCESSORY: Partial<Record<Resident['kind'], Accessory>> = { office: 'briefcase', student: 'backpack', pensioner: 'cane' };
const COFFEE_MINUTES = 30;
const BAG_MINUTES = 40;

/**
 * Какая клетка земли лежит в точке (x, y) — левый верхний угол клетки.
 * Кленовая — дорога x 300–420 до перекрёстка; Садовая — дорога y 1080–1200 во всю ширину;
 * переходы — продолжение тротуаров; стоп-линии — перед переходами по ходу движения.
 */
function groundTile(x: number, y: number, district: DistrictId = 'klenovaya'): string {
  const S = GRID.size;
  // Садовая и перекрёсток
  if (y >= SADOVAYA.top && y < SADOVAYA.bottom) {
    if (x >= ROAD.left && x < ROAD.right) return 'tile-road-intersection';
    if (x === ROAD.left - S || x === ROAD.right) return 'tile-road-crosswalk-h';
    // Стоп-линии: на восток — перед западным переходом, на запад — перед восточным
    if (x === ROAD.left - 2 * S && y === SADOVAYA.bottom - S) return 'tile-road-stopline-right';
    if (x === ROAD.right + S && y === SADOVAYA.top) return 'tile-road-stopline-left';
    return y === SADOVAYA.top + S ? 'tile-road-marking-h' : 'tile-road-asphalt-h';
  }
  // Тротуары Садовой: углы у перекрёстка и бордюр вдоль дороги
  if (y === SADOVAYA.top - S) {
    if (x === ROAD.left - S) return 'tile-curb-corner-nw';
    if (x === ROAD.right) return 'tile-curb-corner-ne';
    if (x >= ROAD.left && x < ROAD.right) return 'tile-road-crosswalk';
    return 'tile-sidewalk-curb-top';
  }
  if (y === SADOVAYA.bottom) return 'tile-sidewalk-curb-bottom';
  // Южнее Садовой — мощёный квартал с домами и двором, дальше газон
  if (y > SADOVAYA.bottom) return x >= GRID.offsetX && x < SAD_SOUTH.right && y < SAD_SOUTH.yardBottom ? 'tile-sidewalk' : 'tile-grass';
  // Кленовая
  if (x >= ROAD.left && x < ROAD.right) {
    // Переход между кафе и «Продуктами»
    if (y === CROSSWALK_Y) return 'tile-road-crosswalk';
    if (x === ROAD.left && y === SADOVAYA.top - 2 * S) return 'tile-road-stopline-down';
    return x === ROAD.left + S ? 'tile-road-marking' : 'tile-road-asphalt';
  }
  if (x === ROAD.left - S) return 'tile-sidewalk-curb-left';
  if (x === ROAD.right) return 'tile-sidewalk-curb-right';
  if (x < GRID.offsetX) return 'tile-grass';
  if (district === 'delovoy') {
    const t = delovoyTile(x, y);
    if (t) return t;
  }
  // Сквер и дворы за Кленовой; у домов Садовой — мощёный двор
  if (x >= SQUARE.x && x < SQUARE.x + SQUARE.w && y >= SQUARE.y) {
    // Дорожки сквера: от входа с Кленовой вдоль и от Садовой к площадке с фонтаном
    if (y === PARK_PATH.row || (x === PARK_PATH.col && y > PARK_PATH.row)) return 'tile-sidewalk';
    return 'tile-grass';
  }
  if (x >= 700 && y < 840 && onBigParkPath(x, y)) return 'tile-sidewalk';
  if (x >= 700) return x >= 860 && y >= 840 ? 'tile-sidewalk' : 'tile-grass';
  return 'tile-sidewalk';
}

/** Деловой квартал за домами проспекта: двор старых домов, площадь Гордеева, аллея. null — как на Кленовой */
function delovoyTile(x: number, y: number): string | null {
  // На месте маленького сквера — мощёный двор старых домов, у прохода к площади — газон
  if (x >= SQUARE.x && x < SQUARE.x + SQUARE.w && y >= SQUARE.y) return x >= 700 && y < 880 ? 'tile-grass' : 'tile-sidewalk';
  if (x < 700 || y >= 840) return null;
  if (onBigParkPath(x, y)) return 'tile-sidewalk';
  // Перед налоговой и бухгалтерией — плитка до верхнего ряда кольца
  if (y < PLAZA.base && x >= 740 && x < 1380) return 'tile-sidewalk';
  // Внутри кольца — сама площадь
  if (x > 740 && x < 1340 && y > PLAZA.base && y < 600) return 'tile-plaza';
  return 'tile-grass';
}

/** Площадь Гордеева: плитка теплее тротуара, вокруг памятника — круг из тёмного камня */
function paintPlaza(ctx: CanvasRenderingContext2D, S: number): void {
  const { x, y } = PLAZA.statue;
  const cy = y - 40;
  ctx.save();
  ctx.fillStyle = 'rgba(140, 104, 70, 0.10)';
  ctx.fillRect(780 * S, 320 * S, 560 * S, 280 * S);
  ctx.strokeStyle = 'rgba(96, 74, 56, 0.35)';
  ctx.lineWidth = 6 * S;
  for (const [rx, ry] of [
    [130, 82],
    [96, 60],
  ]) {
    ctx.beginPath();
    ctx.ellipse(x * S, cy * S, rx * S, ry * S, 0, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.fillStyle = 'rgba(120, 92, 66, 0.12)';
  ctx.beginPath();
  ctx.ellipse(x * S, cy * S, 96 * S, 60 * S, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

/** Клетка — на дорожке большого сквера */
function onBigParkPath(x: number, y: number): boolean {
  return (
    BIG_PARK.rows.some((r) => y === r.y && x >= r.x0 && x <= r.x1) ||
    BIG_PARK.cols.some((c) => x === c.x && y >= c.y0 && y <= c.y1)
  );
}

/** Пятиконечная звёздочка с контуром, ~12 px */
function drawStar(g: Phaser.GameObjects.Graphics, x: number, y: number, color: number): void {
  const pts: Phaser.Math.Vector2[] = [];
  for (let i = 0; i < 10; i++) {
    const a = -Math.PI / 2 + (i * Math.PI) / 5;
    const rad = i % 2 === 0 ? 11 : 5;
    pts.push(new Phaser.Math.Vector2(x + Math.cos(a) * rad, y + Math.sin(a) * rad));
  }
  g.fillStyle(color, 1);
  g.fillPoints(pts, true);
  g.lineStyle(2, COLORS.outline, 1);
  g.strokePoints(pts, true);
}
