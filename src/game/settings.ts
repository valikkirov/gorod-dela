// Настройки игрока, которых нет в симуляции: размер интерфейса и эффекты погоды (графика).
// Хранятся в браузере. Размер «авто» подстраивается под экран: на большом мониторе крупнее.

const KEY = 'gorod-dela:settings';

/** Размер интерфейса: auto — по ширине экрана */
export type UiScale = 'auto' | 0.9 | 1 | 1.15 | 1.3;
export const UI_SCALES: UiScale[] = ['auto', 0.9, 1, 1.15, 1.3];

interface Settings {
  ui: UiScale;
  /** Дождь, снег, листья и облака над картой */
  weatherFx: boolean;
  neighborNotes: boolean;
}

let state: Settings = { ui: 'auto', weatherFx: true, neighborNotes: true };
try {
  state = { ...state, ...(JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<Settings>) };
} catch {
  /* без хранилища — по умолчанию */
}

function store(): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(state));
  } catch {
    /* не сохранилось — до перезапуска */
  }
}

export const settings = {
  get neighborNotes(): boolean { return state.neighborNotes; },
  setNeighborNotes(on: boolean): void {
    state.neighborNotes = on;
    store();
  },
  get ui(): UiScale {
    return state.ui;
  },
  get weatherFx(): boolean {
    return state.weatherFx;
  },
  setUi(v: UiScale): void {
    state.ui = v;
    store();
    applyUiScale();
  },
  setWeatherFx(on: boolean): void {
    state.weatherFx = on;
    store();
  },
};

/** Во сколько раз крупнее интерфейс на этом экране при «авто» */
export function autoScale(): number {
  const w = window.innerWidth;
  const h = window.innerHeight;
  // Телефон и планшет — как нарисовано; большой монитор — крупнее, чтобы кнопки и текст не терялись
  if (w < 900) return 1;
  if (w >= 2200 && h >= 1100) return 1.3;
  if (w >= 1600 && h >= 850) return 1.15;
  return 1;
}

export const uiScale = (): number => (state.ui === 'auto' ? autoScale() : state.ui);

/** Применить размер интерфейса: CSS-переменная --ui (масштабирует панели, окна и кнопки карты) */
export function applyUiScale(): void {
  document.documentElement.style.setProperty('--ui', String(uiScale()));
}

window.addEventListener('resize', () => {
  if (state.ui === 'auto') applyUiScale();
});
