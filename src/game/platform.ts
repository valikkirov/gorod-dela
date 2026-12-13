// Площадка, где запущена игра. Сайт — как раньше. Сборки для площадок (npm run build:yandex / build:vk /
// build:crazygames) подключают их SDK: «игра загружена», разметка геймплея (идёт / стоит), пауза по просьбе
// площадки и облачное сохранение, где оно есть. На площадках нет внешних ссылок, переноса файлом и испытания.
//   Яндекс Игры: yandex.ru/dev/games/doc/ru/concepts/requirements
//   ВКонтакте (VK Bridge): dev.vk.ru/ru/mini-apps/getting-started
//   CrazyGames (SDK v3): docs.crazygames.com/requirements/technical
import { compressToBase64, decompressFromBase64 } from 'lz-string';
import { accountCloud, initAccount, isFreshLogin } from './account';

export type Platform = 'web' | 'yandex' | 'vk' | 'crazygames';
export const PLATFORM = (import.meta.env.VITE_PLATFORM ?? 'web') as Platform;
export const IS_YANDEX = PLATFORM === 'yandex';
/** Игра на площадке: без внешних ссылок и всего, что уводит с неё */
export const IS_PORTAL = PLATFORM !== 'web';
export const IS_PREVIEW = typeof location !== 'undefined' && location.pathname.includes('/preview/');
const params = new URLSearchParams(typeof location === 'undefined' ? '' : location.search);
export const DEBUG_CITY = params.has('seed') || params.has('delovoy');
export const CLOUD_SAVES = !IS_PREVIEW && !DEBUG_CITY;

interface YaPlayer {
  getData(keys?: string[]): Promise<Record<string, unknown>>;
  setData(data: Record<string, unknown>, flush?: boolean): Promise<void>;
}

interface YaSdk {
  features: {
    LoadingAPI?: { ready(): void };
    GameplayAPI?: { start(): void; stop(): void };
  };
  on(event: 'game_api_pause' | 'game_api_resume', cb: () => void): void;
  getPlayer(): Promise<YaPlayer>;
}

interface CgSdk {
  init(): Promise<void>;
  environment?: string;
  game: { gameplayStart(): void; gameplayStop(): void; loadingStart(): void; loadingStop(): void };
  data: { getItem(key: string): string | null; setItem(key: string, value: string): void; removeItem(key: string): void };
}

declare global {
  interface Window {
    YaGames?: { init(): Promise<YaSdk> };
    CrazyGames?: { SDK: CgSdk };
  }
}

/** Общий вид облака площадки: прочитать и записать сохранение */
interface Cloud {
  read(): Promise<{ save?: unknown; savedAt?: unknown; day?: unknown }>;
  write(save: string | null, savedAt: number, urgent: boolean, day?: number): void;
}

let ya: YaSdk | null = null;
/** VK Bridge (только в сборке для ВКонтакте): облако, приглашения друзей */
let vkBridge: typeof import('@vkontakte/vk-bridge').default | null = null;
let cg: CgSdk | null = null;
let cloud: Cloud | null = null;
/** Сохранение из облака, если оно новее местного (строка JSON) */
let cloudSave: string | null = null;
let onPause: (() => void) | null = null;
let onResume: (() => void) | null = null;

/** Местная метка времени последнего сохранения — чтобы выбрать, что новее: облако или браузер */
const STAMP = 'gorod-dela:savedAt';
/** День игры в последнем местном сохранении: при первом входе в аккаунт сравниваем, где игра дальше */
const STAMP_DAY = 'gorod-dela:savedDay';
const CG_SAVE = 'gorod-dela:save';
const CG_AT = 'gorod-dela:savedAt';

function loadScript(src: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = src;
    s.onload = () => resolve();
    s.onerror = () => reject(new Error(src));
    document.head.append(s);
  });
}

function localNumber(key: string): number {
  try {
    return Number(localStorage.getItem(key) ?? 0) || 0;
  } catch {
    return 0;
  }
}

async function initYandex(): Promise<Cloud | null> {
  await loadScript('/sdk.js');
  ya = (await window.YaGames?.init()) ?? null;
  if (!ya) return null;
  ya.on('game_api_pause', () => onPause?.());
  ya.on('game_api_resume', () => onResume?.());
  if (!CLOUD_SAVES) return null;
  const player = await ya.getPlayer();
  return {
    read: () => player.getData(['save', 'savedAt']),
    write: (save, savedAt, urgent) => void player.setData({ save, savedAt }, urgent).catch(() => {}),
  };
}

async function initCrazyGames(): Promise<Cloud | null> {
  await loadScript('https://sdk.crazygames.com/crazygames-sdk-v3.js');
  const sdk = window.CrazyGames?.SDK;
  if (!sdk) return null;
  await sdk.init();
  cg = sdk;
  cg.game.loadingStart();
  // Модуль данных CrazyGames: у вошедших игроков — на их сервере, у остальных — в браузере
  if (!CLOUD_SAVES) return null;
  return {
    read: async () => ({ save: sdk.data.getItem(CG_SAVE), savedAt: sdk.data.getItem(CG_AT) }),
    write: (save, savedAt) => {
      if (save === null) sdk.data.removeItem(CG_SAVE);
      else sdk.data.setItem(CG_SAVE, save);
      sdk.data.setItem(CG_AT, String(savedAt));
    },
  };
}

/** Хранилище ВКонтакте: значение — до 4096 байт, поэтому сжатое сохранение режем на куски */
const VK_CHUNK = 4000;
const VK_KEYS = { n: 'gd_n', at: 'gd_at', day: 'gd_day', part: (i: number) => `gd_${i}` };
/** ВКонтакте ограничивает частоту запросов: в облако — не чаще раза в 5 минут (и при сворачивании) */
const VK_EVERY = 5 * 60_000;

async function initVk(): Promise<Cloud | null> {
  const { default: bridge } = await import('@vkontakte/vk-bridge');
  await bridge.send('VKWebAppInit');
  vkBridge = bridge;
  // Приложение ВКонтакте свернули или открыли поверх другой экран — игра на паузе
  bridge.subscribe((e) => {
    if (e.detail.type === 'VKWebAppViewHide') onPause?.();
    if (e.detail.type === 'VKWebAppViewRestore') onResume?.();
  });
  if (!CLOUD_SAVES) return null;
  const get = async (keys: string[]): Promise<Record<string, string>> => {
    const out: Record<string, string> = {};
    for (let i = 0; i < keys.length; i += 20) {
      const r = await bridge.send('VKWebAppStorageGet', { keys: keys.slice(i, i + 20) });
      for (const { key, value } of r.keys) out[key] = value;
    }
    return out;
  };
  let written = 0;
  // Облако ВКонтакте: одно и то же у игрока на телефоне, в приложении и на vk.com
  return {
    read: async () => {
      const head = await get([VK_KEYS.n, VK_KEYS.at, VK_KEYS.day]);
      const n = Number(head[VK_KEYS.n] || 0);
      if (!n) return {};
      const parts = await get(Array.from({ length: n }, (_, i) => VK_KEYS.part(i)));
      const save = Array.from({ length: n }, (_, i) => parts[VK_KEYS.part(i)] ?? '').join('');
      written = n;
      return { save, savedAt: head[VK_KEYS.at], day: head[VK_KEYS.day] };
    },
    write: (save, savedAt, _urgent, day) => {
      const chunks = save === null ? [] : (save.match(new RegExp(`[\\s\\S]{1,${VK_CHUNK}}`, 'g')) ?? []);
      const jobs: Promise<unknown>[] = chunks.map((value, i) => bridge.send('VKWebAppStorageSet', { key: VK_KEYS.part(i), value }));
      // Старые лишние куски — стереть
      for (let i = chunks.length; i < written; i++) jobs.push(bridge.send('VKWebAppStorageSet', { key: VK_KEYS.part(i), value: '' }));
      written = chunks.length;
      // Заголовок — после кусков: недописанное сохранение не прочитается как целое
      void Promise.all(jobs)
        .then(() =>
          Promise.all([
            bridge.send('VKWebAppStorageSet', { key: VK_KEYS.n, value: String(chunks.length) }),
            bridge.send('VKWebAppStorageSet', { key: VK_KEYS.at, value: String(savedAt) }),
            bridge.send('VKWebAppStorageSet', { key: VK_KEYS.day, value: String(day ?? 0) }),
          ]),
        )
        .catch(() => {});
    },
  };
}

async function readPlatformSave(): Promise<{ storage: Cloud; save: string | null } | null> {
  let storage: Cloud | null;
  if (PLATFORM === 'web') {
    if (!CLOUD_SAVES || !(await initAccount())) return null;
    storage = accountCloud;
  } else {
    storage = await (PLATFORM === 'yandex' ? initYandex() : PLATFORM === 'crazygames' ? initCrazyGames() : initVk());
  }
  if (!storage) return null;
  const data = await storage.read();
  const stamp = localNumber(STAMP);
  // При первом входе сравниваем прогресс, при следующих запусках — время сохранения.
  const takeCloud = PLATFORM === 'web' && isFreshLogin() && stamp > 0
    ? Number(data.day ?? 0) >= localNumber(STAMP_DAY)
    : Number(data.savedAt ?? 0) > stamp;
  const save = takeCloud && typeof data.save === 'string' ? decompressFromBase64(data.save) || null : null;
  return { storage, save };
}

/**
 * Подключить площадку до старта игры. На сайте — сразу. На площадках — SDK и облачное сохранение
 * (если оно новее, чем в этом браузере). Ошибки SDK игру не ломают: она идёт с местным сохранением.
 */
export async function initPlatform(): Promise<void> {
  cloud = null;
  cloudSave = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), 6000);
    });
    const loaded = await Promise.race([readPlatformSave(), timeout]);
    cloud = loaded?.storage ?? null;
    cloudSave = loaded?.save ?? null;
  } catch {
    // Если облако недоступно, стартуем с местным сохранением.
  } finally {
    clearTimeout(timer);
  }
}

/** Облачное сохранение новее местного: его и загружаем (один раз) */
export function takeCloudSave(): string | null {
  const s = cloudSave;
  cloudSave = null;
  return s;
}

let lastCloud = 0;

/** Метка относится только к сохранению, которое браузер принял. */
export function stampLocalSave(now: number, day: number): void {
  try {
    localStorage.setItem(STAMP, String(now));
    localStorage.setItem(STAMP_DAY, String(day));
  } catch {
    /* без хранилища метки нет */
  }
}

/** Раз в минуту и при сворачивании отправляем сохранение в облако. */
export function syncSave(json: string, day: number, urgent: boolean, storedLocally: boolean): void {
  const now = Date.now();
  if (storedLocally) stampLocalSave(now, day);
  if (!cloud || (!urgent && now - lastCloud < (PLATFORM === 'vk' ? VK_EVERY : 60_000))) return;
  try {
    // Лимит Яндекса — 200 КБ на игрока: сжатое сохранение в 5–10 раз меньше
    cloud.write(compressToBase64(json), now, urgent, day);
    lastCloud = now;
  } catch {
    /* локальная игра уже сохранена */
  }
}

/** «Начать заново»: стереть и облачное сохранение, иначе на другом устройстве вернётся старая игра */
export function clearCloud(): void {
  const now = Date.now();
  stampLocalSave(now, 0);
  try {
    cloud?.write(null, now, true);
  } catch {
    /* местное сохранение можно удалить и без облака */
  }
}

/** Игра загрузилась, можно играть */
export function gameReady(): void {
  ya?.features.LoadingAPI?.ready();
  cg?.game.loadingStop();
}

let playing: boolean | null = null;

/** Геймплей идёт или стоит: пауза, свёрнутая вкладка, пауза от площадки */
export function setPlaying(on: boolean): void {
  if ((!ya && !cg) || playing === on) return;
  playing = on;
  if (on) {
    ya?.features.GameplayAPI?.start();
    cg?.game.gameplayStart();
  } else {
    ya?.features.GameplayAPI?.stop();
    cg?.game.gameplayStop();
  }
}

/** Площадка просит паузу (реклама, свёрнутое приложение) и потом разрешает продолжить */
export function onPlatformPause(pause: () => void, resume: () => void): void {
  onPause = pause;
  onResume = resume;
}

/** Позвать друзей в игру: во ВКонтакте — окно приглашения; false — на этой площадке нельзя */
export async function inviteFriends(): Promise<boolean> {
  if (!vkBridge) return false;
  try {
    await vkBridge.send('VKWebAppShowInviteBox', {});
    return true;
  } catch {
    return false;
  }
}

/** Можно позвать друзей средствами площадки */
export const canInviteFriends = (): boolean => !!vkBridge;
