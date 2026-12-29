// Язык — первым: от него зависят тексты-константы в остальных модулях
import './game/lang';
import { openYandexOwner, identityBlocked } from './game/yandexOwner';
import { separateLegacy } from './game/yandexLegacy';
import { openClient } from './game/clientSlot';
import { useWebMultisampling } from './game/webRendering';

import { prepareYandexSdk } from './game/yandexSdk';
import { saveSlot, showReload } from './game/saveSlot';
import { holidayDayOf, isHolidayDate } from './sim/holiday';
import { isWinter, useEnglishSigns, useWinter } from './game/atlas';
import { seasonOf } from './sim/calendar';
import Phaser from 'phaser';
import '@fontsource/rubik/500.css';
import '@fontsource/rubik/600.css';
import '@fontsource/nunito/400.css';
import '@fontsource/nunito/700.css';
import './style.css';
import { checkFriends, invitesOn } from './game/invite';
import { Hud } from './game/hud';
import { StreetScene, type SceneHooks } from './game/StreetScene';
import { SkyScene } from './game/sky';
import { awaitRecovery, restoreYandex } from './game/saveRecovery';
import { autosave, loadGame } from './game/save';
import { coachDone, coachSale, coachSignal, resetCoach, startCoach } from './game/coach';
import { effectiveGameSpeed, type CoachPace } from './game/coachPace';
import { vkSyncMenu } from './game/vkSync';
import { yandexSyncMenu } from './game/yandexSyncMenu';
import { initMenu, openMenu, onMenuClosed } from './game/mainMenu';
import { LANGUAGE_CHANGE, switchLang } from './game/lang';
import { Simulation } from './sim/simulation';
import { City } from './sim/city';
import type { DistrictId } from './sim/world';
import { initMetrika } from './game/metrika';
import { initTelegram } from './game/telegram';
import { CHALLENGE, isChallenge, saveKeyFor } from './game/challenge';
import { Drawer, isWide } from './game/drawer';
import { sound } from './game/sound';
import { initMobileControls } from './game/mobileControls';
import { initSoundPanel } from './game/soundPanel';
import logoRu from './game/art/logo-ru.webp';
import logoEn from './game/art/logo-en.webp';
import { getLang } from './sim/i18n';
import { bindYandexOwner, gameReady, initPlatform, identifyOwner, takeCloudSave, newVkRunId, IS_PORTAL, onPlatformPause, PLATFORM, setPlaying, yandexSync } from './game/platform';
import { IS_VK_QA, LEGACY_KEY, scopeYandexKeys } from './game/vkQa';

// Маркер изолированной тестовой VK-сборки: её нельзя путать с действующей игрой.
if (IS_VK_QA) document.documentElement.classList.add('vk-qa');

// Метрика — на сайте и на российских площадках (Яндекс Игры сами советуют её ставить в код игры).
// На CrazyGames без неё: там игроки из ЕС, а окна согласия на сбор данных у нас нет
if (PLATFORM !== 'crazygames') initMetrika();
// Telegram только на сайте
if (!IS_PORTAL) void initTelegram();
// Static chrome is refreshed in place; click handlers are registered exactly once.
function refreshLanguageChrome(): void {
  const en = getLang() === 'en';
  const brand = document.querySelector('#brand');
  if (brand) brand.innerHTML = `<img src="${en ? logoEn : logoRu}" alt="${en ? 'Cornerstone Cafe' : 'Город дела'}" height="56" />`;
  if (PLATFORM !== 'vk') for (const btn of document.querySelectorAll<HTMLButtonElement>('.lang-switch')) {
    btn.innerHTML = `<span aria-hidden="true">🌐</span>${en ? 'RU' : 'EN'}`;
    btn.title = en ? 'Русский' : 'English';
    btn.setAttribute('aria-label', btn.title);
    btn.hidden = false;
  }
}
refreshLanguageChrome();
for (const btn of document.querySelectorAll<HTMLButtonElement>('.lang-switch')) btn.addEventListener('click', switchLang);
window.addEventListener(LANGUAGE_CHANGE, refreshLanguageChrome);
// Площадка (Яндекс, ВКонтакте, CrazyGames): SDK и облачное сохранение — до загрузки игры (на сайте — сразу)

const params = new URLSearchParams(location.search);
// ?seed=N — новый город с этим seed (без загрузки сохранения); ?challenge — испытание недели
const challenge = isChallenge();
const scoped = PLATFORM === 'web' || PLATFORM === 'vk';
let owner: Awaited<ReturnType<typeof openYandexOwner>> | undefined;
if (PLATFORM === 'yandex') {
  try {
    owner = await openYandexOwner(() => {
      saveSlot(saveKey).stop();
      identityBlocked();
    });
    scopeYandexKeys(owner.scope);
    bindYandexOwner(owner);
  } catch {
    identityBlocked();
    (await prepareYandexSdk())?.features.LoadingAPI?.ready();
    await new Promise<never>(() => {});
  }
}
const saveKey = params.has('seed') && (scoped || PLATFORM === 'yandex')
  ? saveKeyFor(challenge) + (scoped ? ':sandbox' : ':ya-seed') : saveKeyFor(challenge);
async function startSession(): Promise<City | null> {
  const load = () => params.has('seed') ? null : loadGame(saveKey);
  if (scoped) {
    let owner;
    try {
      owner = await Promise.race([identifyOwner(),new Promise<never>((_,reject) =>
        setTimeout(() => reject(Error('Identity timeout')),12000))]);
    } catch {
      showReload();
      return new Promise<never>(() => {});
    }
    const slot = openClient(saveKey + ':' + owner.id,saveKey);
    slot.bindAccount(owner.current);
    if (PLATFORM === 'web') window.addEventListener('storage', () => {
      if (!owner.current()) { slot.stop(); location.reload(); }
    });
    let city: City | null = null;
    const ok = await slot.run(async () => {
      if (!challenge && !params.has('seed')) await initPlatform();
      slot.assertCurrent();
      const incoming = takeCloudSave();
      if (incoming) await slot.commit(incoming);
      if (!slot.baseline && !params.has('seed')) await slot.offerLegacy();
      city = load();
      if (!params.has('seed') && slot.baseline && !city) throw Error('Cannot restore city');
      return true;
    });
    if (!ok) return new Promise<never>(() => {});
    return city;
  }
  if (PLATFORM !== 'yandex') {
    await initPlatform();
    return load();
  }
  let loaded: City | null = null;
  const slot = saveSlot(saveKey,true);
  if (owner) slot.bindOwner(owner.check);
  const opened = await slot.open(async () => {
    await slot.watchDraft();
    await slot.recoverClose(raw => !!restoreYandex(raw));
    await initPlatform();
    await owner?.check();
    if (slot.pendingReset) throw Error('Cannot verify interrupted reset');
    slot.assertCurrent();
    loaded = load();
    if (loaded) slot.rememberMigration(JSON.stringify(loaded.serialize()));
    return true;
  });
  if (!opened) {
    (await prepareYandexSdk())?.features.LoadingAPI?.ready();
    return new Promise<never>(() => {});
  }
  return loaded;
}
const restored = await startSession();
if (PLATFORM === 'yandex' && !challenge && !params.has('seed')) {
  if (owner) {
    try { await separateLegacy(LEGACY_KEY, saveKey, !!restored, owner.check, gameReady); }
    catch {
      saveSlot(saveKey).stop();
      showReload();
      gameReady();
      await new Promise<never>(() => {});
    }
  }
  if (!restored) await awaitRecovery(saveKey, yandexSync(), () => JSON.stringify(new City(new Simulation(1)).serialize()), gameReady);
}
const city = restored ??
  new City(new Simulation(challenge ? CHALLENGE.seed : Number(params.get('seed') ?? 1)));
if (PLATFORM === 'vk' && !restored && !challenge && !params.has('seed')) city.runId = newVkRunId();
// Новогодний сезон — по календарю игрока; ?season=ny|eve|newyear|off — посмотреть без ожидания
{
  const now = new Date();
  const q = params.get('season');
  const test = q === 'ny' || q === 'eve' || q === 'newyear';
  city.main.setHoliday(test || (q !== 'off' && isHolidayDate(now.getMonth() + 1, now.getDate())));
  // Зимний вид карты: новогодний сезон по календарю игрока или зима игрового года
  if (city.main.holiday || city.main.season === 'winter') useWinter();
  if (getLang() === 'en') useEnglishSigns();
  city.main.setHolidayDay(q === 'eve' || q === 'newyear' ? q : holidayDayOf(now.getMonth() + 1, now.getDate()));
}
// ?delovoy — сразу открыть деловой квартал (для проверки)
if (params.has('delovoy')) city.openDistrict();
const saveOnPause = autosave(city, saveKey, !!restored);
function recheckCloud() {
  const sync = yandexSync();
  if (sync) return saveSlot(saveKey).run(async () => { await sync.recheck(); return true; });
}
if (PLATFORM === 'yandex') {
  document.addEventListener('visibilitychange', () => { if (!document.hidden) void recheckCloud(); });
  window.addEventListener('focus', () => void recheckCloud());
}
// Город — одна карта: Кленовая (главная сцена) и, когда откроется, деловой квартал восточнее,
// за общей железной дорогой (своя сцена поверх, камера общая)
const scene = new StreetScene();
const sky = new SkyScene();
let neighbor: StreetScene | null = null;
const drawer = new Drawer((css) => scene.setCovered(css));
/** Сцена района, где точка из панели */
const sceneOf = (sim: Simulation): StreetScene => (neighbor && sim.district === neighborSim()?.district ? neighbor : scene);
const neighborSim = (): Simulation | null => city.branch;
let coachPace: CoachPace = 'play';
let platformPaused = false;
const hud = new Hud(
  city,
  () => {
    for (const s of [scene, neighbor]) {
      s?.select(null);
      s?.selectPlace(null, false);
    }
  },
  (r) => sceneOf(hud.current).select(r),
  challenge,
);

// Друзья по приглашению: сколько открыли заведения — при запуске и раз в пять минут (не в испытании)
if (!challenge && invitesOn()) {
  const poll = () => void checkFriends(city).then((n) => hud.friendsGained(n));
  poll();
  setInterval(poll, 5 * 60_000);
}

// Канвас — во всё место под карту, в физических пикселях экрана: на телефонах графика чёткая.
// Что и в каком масштабе видно, решает камера сцены.
const DPR = Math.min(window.devicePixelRatio || 1, 2.5);
const gameEl = document.getElementById('game')!;
hud.onExpand = () => drawer.open();
const game = new Phaser.Game({
  type: Phaser.AUTO,
  // Leave time for Bridge callbacks and taps while street textures load.
  loader: scoped ? {
    // Web loads both sign atlases. Bound concurrent decodes so touch input
    // can run between batches of large texture uploads.
    maxParallelDownloads: PLATFORM === 'web' ? 2 : 6,
    imageLoadType: 'HTMLImageElement',
  } : {},
  antialiasGL: !scoped || useWebMultisampling(),
  parent: 'game',
  backgroundColor: '#9cc27a',
  scale: {
    mode: Phaser.Scale.NONE,
    width: Math.max(1, gameEl.clientWidth * DPR),
    height: Math.max(1, gameEl.clientHeight * DPR),
    zoom: 1 / DPR,
  },
  scene: [],
});

/** Нажали на что-то в другом районе — панель сначала переходит туда */
function focus(sim: Simulation): void {
  if (hud.current.district === sim.district) return;
  const point = city.point(sim.district);
  if (!point) return;
  hud.show(point);
  scene.setFocus(sim.district);
}

const hooksFor = (sim: Simulation, host?: StreetScene): SceneHooks => ({
  sim,
  city,
  host,
  sky,
  onLook: (district) => {
    const point = city.point(district);
    if (point && hud.current.district !== district) hud.show(point);
  },
  lessonWalker: () => sim === city.main && coachPace === 'inspect' ? hud.lessonResidentId : undefined,
  getSpeed: () => effectiveGameSpeed(hud.speed, coachPace, platformPaused),
  onSelect: (r) => {
    // Снятие выбора (крестик, «К управлению кафе») приходит от обеих сцен — панель не переключаем
    if (r) focus(sim);
    hud.select(r);
    if (r) coachSignal('resident');
    if (r) drawer.open();
  },
  onPlace: (p) => {
    if (p) focus(sim);
    hud.selectPlace(p);
    if (p) drawer.open();
    else drawer.collapse();
  },
  wide: isWide,
  onFrame: () => {
    // Квартал открылся — он появляется на той же карте, за насыпью
    if (city.branch && !neighbor) addNeighbor(city.branch);
    hud.frame();
  },
  onSale: (sale) => {
    // Не повторяем первый успех на другой точке: в обучении важна первая покупка стартового бизнеса.
    if (sim === city.main) coachSale(sale);
  },
  onDayEnd: () => {
    hud.onDayEnd();
    // Завтра другой сезон и другой вид карты — перезапуститься, когда игрок закроет отчёт
    const next = seasonOf(city.main.today) === 'winter' || city.main.holiday;
    if (next !== isWinter()) hud.seasonReload = true;
    drawer.open();
  },
  onStep: (id) => hud.onStep(id),
  onBankrupt: () => hud.onBankrupt(),
  onCreate: () => {
    // Карта нарисована — площадке можно сказать, что игра загружена (повторный вызов при смене района безвреден)
    gameReady();
    syncPlaying();
  },
});
game.scene.add('street', scene, true, hooksFor(city.main));
game.scene.add('sky', sky, true);
window.addEventListener(LANGUAGE_CHANGE, () => {
  useEnglishSigns(getLang() === 'en');
  scene.refreshLanguage();
  neighbor?.refreshLanguage();
  hud.refreshLanguage();
});

/** Деловой квартал на карте: своя сцена поверх Кленовой, камеру ведёт Кленовая */
function addNeighbor(sim: Simulation): void {
  neighbor = new StreetScene('street-delovoy');
  game.scene.add('street-delovoy', neighbor, true, hooksFor(sim, scene));
  // Небо остаётся поверх обоих районов
  game.scene.bringToTop('sky');
  Object.assign(window, { neighbor });
}

/** Перейти в другой район: камера едет туда по карте, панель — на точку района */
function switchTo(district: DistrictId): void {
  const sim = city.point(district);
  if (!sim) return;
  if (city.branch && !neighbor) addNeighbor(city.branch);
  if (hud.current.district !== district) hud.show(sim);
  scene.flyTo(district);
}
hud.onSwitch = switchTo;
hud.onShowPlace = (district, id) => {
  switchTo(district);
  const s = district === city.main.district ? scene : neighbor;
  const sim = city.point(district);
  if (s && sim) s.selectPlace(sim.at(id));
};
hud.viewDistrict = () => scene.viewDistrict();
// «📍 Показать на карте»: панель уезжает вниз, камера — к зданию точки, рамка горит пару секунд
hud.onLookAt = (district, id) => {
  const sim = city.point(district);
  if (!sim) return;
  if (city.branch && !neighbor) addNeighbor(city.branch);
  if (hud.current.district !== district) hud.show(sim);
  const s = district === city.main.district ? scene : neighbor;
  const place = sim.at(id);
  if (!s || !place) return;
  drawer.collapse();
  // Без flyTo: тот ведёт к середине района, а нам нужно само здание в центре кадра
  s.selectPlace(place, false, false);
  s.lookAt(place.rect);
  setTimeout(() => {
    if (s.selectedPlace === place) s.selectPlace(null, false);
  }, 2500);
};

// ——— Площадка: «игра загружена», геймплей идёт или стоит, пауза по просьбе площадки ———
// CrazyGames просит не останавливать геймплей, когда игрок просто ушёл с вкладки
const syncPlaying = () =>
  setPlaying(effectiveGameSpeed(hud.speed, coachPace, platformPaused) > 0 && (PLATFORM === 'crazygames' || !document.hidden));
let startingGame = true;
let previousSpeed = hud.speed;
hud.onSpeedChange = () => {
  syncPlaying();
  const paused = previousSpeed > 0 && hud.speed === 0;
  previousSpeed = hud.speed;
  if (paused && (scoped || PLATFORM === 'yandex') && !challenge && !params.has('seed') && !startingGame) saveOnPause();
};
document.addEventListener('visibilitychange', syncPlaying);
let resumeSpeed = 1;
onPlatformPause(
  () => {
    platformPaused = true;
    resumeSpeed = hud.speed;
    hud.setSpeed(0);
    sound.hold('platform', true);
  },
  () => {
    platformPaused = false;
    if (PLATFORM === 'yandex') void recheckCloud();
    hud.setSpeed(resumeSpeed);
    sound.hold('platform', false);
  },
);
if (IS_PORTAL) {
  // Окно игры без фокуса (нажали на интерфейс площадки) — звук молчит
  window.addEventListener('blur', () => sound.hold('focus', true));
  window.addEventListener('focus', () => sound.hold('focus', false));
  // Ни выделения, ни контекстного меню по игровому полю и панели
  document.addEventListener('contextmenu', (ev) => {
    if (!(ev.target as HTMLElement).closest('textarea, input')) ev.preventDefault();
  });
  document.documentElement.classList.add('in-yandex');
}

// Главное меню: кнопка ☰ над картой; на площадках (ВКонтакте требует стартовое меню) — сразу при запуске
const coachCtx = {
  city,
  speed: () => hud.speed,
  run: (speed: number) => hud.setSpeed(speed),
  want: () => hud.lessonWant,
  tab: (tab: import('./game/lessonAdvice').Destination) => {
    hud.lessonTab(tab === 'map' ? 'overview' : tab);
    if (tab === 'map') drawer.collapse();
  },
  openDrawer: () => drawer.open(),
  collapseDrawer: () => drawer.collapse(),
  residentId: () => hud.lessonResidentId,
  showResident: (id?: number) => {
    const people = city.main.residents;
    const person = id === undefined ? people.find(r => r.walking) ?? people[0] : people.find(r => r.id === id);
    if (person) {
      hud.show(city.main);
      hud.select(person);
      drawer.open();
      coachSignal('resident');
    }
  },
  showStock: () => hud.showStockLesson(),
  showOverview: () => hud.show(city.main),
  showReport: () => {
    // Финальная подсказка гарантированно показывает отчёт первой точки.
    if (hud.current !== city.main) hud.show(city.main);
    hud.showLastReport();
  },
  setPace: (pace: CoachPace) => {
    coachPace = pace;
    document.querySelectorAll<HTMLButtonElement>('#speeds [data-role]').forEach(button => {
      button.disabled = pace === 'inspect';
    });
    document.documentElement.classList.toggle('coach-time-paused', pace === 'inspect');
    // «Промотать до утра» обходит обычный тик симуляции: не даём его вызвать
    // во время чтения карточки, выбора бизнеса или настройки цены.
    document.querySelectorAll<HTMLButtonElement>('#speeds .skip').forEach((button) => {
      button.disabled = pace === 'inspect';
    });
    syncPlaying();
  },
};
// Keep DOM controls and SDK callbacks live without continually repainting
// the paused city. Wait for both scenes to finish loading and draw once.
function pauseMenuMap() {
  if (PLATFORM !== 'vk' && PLATFORM !== 'yandex') return;
  let held = false;
  const freeze = () => {
    if (!scene.sys.isActive() || !sky.sys.isActive()) return;
    game.events.off(Phaser.Core.Events.POST_RENDER, freeze);
    if (game.isPaused || hud.speed !== 0) return;
    game.pause();
    held = true;
  };
  const redraw = () => {
    if (!held) return;
    held = false;
    game.events.on(Phaser.Core.Events.POST_RENDER, freeze);
    game.resume();
  };
  game.events.on(Phaser.Core.Events.POST_RENDER, freeze);
  window.addEventListener('resize', redraw);
  window.addEventListener(LANGUAGE_CHANGE, redraw);
  return () => {
    game.events.off(Phaser.Core.Events.POST_RENDER, freeze);
    window.removeEventListener('resize', redraw);
    window.removeEventListener(LANGUAGE_CHANGE, redraw);
    if (held) game.resume();
  };
}
initMenu(
  {
    sync: !challenge && !params.has('seed') ? PLATFORM === 'vk' ? vkSyncMenu(city, openMenu) : PLATFORM === 'yandex' ? yandexSyncMenu(city, openMenu) : undefined : undefined,
    started: () => city.main.cafe.opened || city.main.today > 1,
    pause: () => {
      const was = hud.speed;
      hud.setSpeed(0);
      const release = pauseMenuMap();
      return () => { release?.(); hud.setSpeed(was); };
    },
    replayTutorial: () => {
      resetCoach();
      startCoach(coachCtx, { replay: true });
    },
    extra: () => hud.menuBlock(),
    action: (ev) => hud.menuAction(ev),
    change: (ev) => hud.menuChange(ev),
  },
  IS_PORTAL && !params.has('seed'),
);
startingGame = false;
// Первый запуск — обучение прямо в игре: подсказка ведёт по шагам (с ?seed — для отладки — не показываем)
if (!params.has('seed') && !coachDone()) onMenuClosed(() => { if (!coachDone() && !document.querySelector('.coach-bubble')) startCoach(coachCtx); });

// Канвас подстраивается под место между верхней панелью и карточкой
new ResizeObserver(() => game.scale.resize(Math.max(1, gameEl.clientWidth * DPR), Math.max(1, gameEl.clientHeight * DPR))).observe(gameEl);

// Звук: кнопка над масштабом открывает настройки; щелчки по кнопкам интерфейса
initSoundPanel();
initMobileControls();
const soundBtn = document.getElementById('sound')!;
// Браузер разрешает звук только после жеста: включённый в прошлый раз звук стартует с первого нажатия
window.addEventListener('pointerdown', () => sound.resumeIfEnabled(), { once: true, capture: true });
document.addEventListener('click', (ev) => {
  const btn = (ev.target as HTMLElement).closest('button');
  if (!btn || btn === soundBtn) return;
  sound.play(btn.dataset.action === 'tab' ? 'ui-tab' : 'ui-click', 0.6);
});

// Кнопки масштаба поверх карты
document.getElementById('zoom')!.addEventListener('click', (ev) => {
  const z = (ev.target as HTMLElement).closest<HTMLElement>('[data-zoom]')?.dataset.zoom;
  if (z === 'in') scene.zoomBy(1.35);
  if (z === 'out') scene.zoomBy(1 / 1.35);
  if (z === 'fit') scene.fitView();
});

// Доступ из консоли браузера для отладки: window.sim
Object.assign(window, { sim: city.main, city, scene });
