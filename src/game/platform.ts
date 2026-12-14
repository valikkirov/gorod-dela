// Площадка, где запущена игра. Сайт — как раньше. Сборки для площадок (npm run build:yandex / build:vk /
// build:crazygames) подключают их SDK: «игра загружена», разметка геймплея (идёт / стоит), пауза по просьбе
// площадки и облачное сохранение, где оно есть. На площадках нет внешних ссылок, переноса файлом и испытания.
//   Яндекс Игры: yandex.ru/dev/games/doc/ru/concepts/requirements
//   ВКонтакте (VK Bridge): dev.vk.ru/ru/mini-apps/getting-started
//   CrazyGames (SDK v3): docs.crazygames.com/requirements/technical
import { compressToBase64, decompressFromBase64 } from 'lz-string';
import { accountCloud, initAccount } from './account';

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
  features?: {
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
  read(signal: AbortSignal): Promise<{ save?: unknown; savedAt?: unknown; day?: unknown; readOnly?: boolean }>;
  write(save: string | null, savedAt: number, urgent: boolean, day?: number): void | Promise<void>;
}

interface CloudCopy {
  json: string;
  savedAt: number;
}

interface CloudConnection {
  storage: Cloud | null;
  save: CloudCopy | null;
}

let ya: YaSdk | null = null;
/** VK Bridge (только в сборке для ВКонтакте): облако, приглашения друзей */
let vkBridge: typeof import('@vkontakte/vk-bridge').default | null = null;
let cg: CgSdk | null = null;
/** null — облако не настроено. Запись разрешена после успешного чтения или подтверждения пустого облака. */
let cloud: CloudConnection | 'unavailable' | null = null;
let lastCloud = 0;
let playing: boolean | null = null;
let onPause: (() => void) | null = null;
let onResume: (() => void) | null = null;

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

async function initYandex(): Promise<Cloud | null> {
  await loadScript('/sdk.js');
  const sdk = await window.YaGames?.init?.();
  if (typeof sdk?.on !== 'function') throw new Error('SDK Яндекс Игр не инициализирован');
  sdk.on('game_api_pause', () => onPause?.());
  sdk.on('game_api_resume', () => onResume?.());
  ya = sdk;
  if (!CLOUD_SAVES) return null;
  const player = await sdk.getPlayer?.();
  if (typeof player?.getData !== 'function' || typeof player.setData !== 'function') {
    throw new Error('Хранилище Яндекс Игр недоступно');
  }
  return {
    read: () => player.getData(['save', 'savedAt']),
    write: (save, savedAt, urgent) => void player.setData({ save, savedAt }, urgent).catch(() => {}),
  };
}

async function initCrazyGames(): Promise<Cloud | null> {
  await loadScript('https://sdk.crazygames.com/crazygames-sdk-v3.js');
  const sdk = window.CrazyGames?.SDK;
  if (typeof sdk?.init !== 'function') throw new Error('SDK CrazyGames не инициализирован');
  await sdk.init();
  if (sdk.environment === 'disabled') return null;
  const game = sdk.game;
  if (typeof game?.loadingStart !== 'function' || typeof game.loadingStop !== 'function' ||
      typeof game.gameplayStart !== 'function' || typeof game.gameplayStop !== 'function') {
    throw new Error('SDK CrazyGames не инициализирован');
  }
  game.loadingStart();
  cg = sdk;
  // Модуль данных CrazyGames: у вошедших игроков — на их сервере, у остальных — в браузере
  if (!CLOUD_SAVES) return null;
  const data = sdk.data;
  if (typeof data?.getItem !== 'function' || typeof data.setItem !== 'function' || typeof data.removeItem !== 'function') {
    throw new Error('Хранилище CrazyGames недоступно');
  }
  return {
    read: async () => {
      const save = data.getItem(CG_SAVE);
      if (save === undefined) throw new Error('Хранилище CrazyGames не вернуло результат чтения');
      return { save, savedAt: data.getItem(CG_AT) };
    },
    write: (save, savedAt) => {
      if (save === null) data.removeItem(CG_SAVE);
      else data.setItem(CG_SAVE, save);
      data.setItem(CG_AT, String(savedAt));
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

async function readPlatformSave(signal: AbortSignal): Promise<CloudConnection | null> {
  let storage: Cloud | null;
  if (PLATFORM === 'web') {
    if (!CLOUD_SAVES || !(await initAccount(signal))) return null;
    storage = accountCloud;
  } else {
    storage = await (PLATFORM === 'yandex' ? initYandex() : PLATFORM === 'crazygames' ? initCrazyGames() : initVk());
  }
  if (!storage) return null;
  const data = await storage.read(signal);
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Хранилище не вернуло результат чтения');
  if (data.readOnly) storage = null;
  if (data.save == null) return { storage, save: null };
  const json = typeof data.save === 'string' ? decompressFromBase64(data.save) : null;
  if (!json) throw new Error('Облачную копию не удалось распаковать');
  const savedAt = Number(data.savedAt ?? 0);
  return { storage, save: { json, savedAt: Number.isFinite(savedAt) ? savedAt : 0 } };
}

/**
 * Подключить SDK или аккаунт и проверить облачную копию до старта игры.
 * По истечении срока ожидания игра запускается с местной копии и без синхронизации.
 */
export async function initPlatform(): Promise<void> {
  cloud = null;
  lastCloud = 0;
  ya = null;
  cg = null;
  playing = null;
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new Error('Истёк срок чтения облачной копии'));
      }, 6000);
    });
    cloud = await Promise.race([readPlatformSave(controller.signal), timeout]);
  } catch {
    if (CLOUD_SAVES) suspendCloudSync();
  } finally {
    clearTimeout(timer);
  }
}

export function cloudSaveStatus(): 'disabled' | 'unavailable' | 'ready' {
  if (!cloud) return 'disabled';
  return cloud === 'unavailable' || !cloud.storage ? 'unavailable' : 'ready';
}

/** Блокируем изменения в облаке до следующей проверки при запуске. */
export function suspendCloudSync(): void {
  if (cloud === 'unavailable') return;
  cloud = 'unavailable';
  if (typeof window !== 'undefined') window.dispatchEvent?.(new Event('gorod-dela:cloud-unavailable'));
}

/** Полученную копию проверяет и сравнивает с местной загрузчик игры. */
export function takeCloudSave(): CloudCopy | null {
  if (!cloud || cloud === 'unavailable') return null;
  const save = cloud.save;
  cloud.save = null;
  return save;
}

/** Раз в минуту и при сворачивании отправляем сохранение в облако. */
export function syncSave(json: string, savedAt: number, day: number, urgent: boolean): void {
  if (!cloud || cloud === 'unavailable' || (!urgent && savedAt - lastCloud < (PLATFORM === 'vk' ? VK_EVERY : 60_000))) return;
  const connection = cloud;
  const { storage } = connection;
  if (!storage) return;
  try {
    // Лимит Яндекса — 200 КБ на игрока: сжатое сохранение в 5–10 раз меньше
    void storage.write(compressToBase64(json), savedAt, urgent, day)?.catch(() => {
      if (cloud === connection) suspendCloudSync();
    });
    lastCloud = savedAt;
  } catch {
    /* локальная игра уже сохранена */
  }
}

/** «Начать заново» удаляет облачную копию после успешной проверки облака. */
export async function clearCloud(savedAt: number): Promise<boolean> {
  if (!cloud || cloud === 'unavailable' || !cloud.storage) return false;
  const connection = cloud;
  try {
    await cloud.storage.write(null, savedAt, true);
    return true;
  } catch {
    if (cloud === connection) suspendCloudSync();
    return false;
  }
}

/** Игра загрузилась, можно играть */
export function gameReady(): void {
  ya?.features?.LoadingAPI?.ready?.();
  cg?.game.loadingStop();
}

/** Геймплей идёт или стоит: пауза, свёрнутая вкладка, пауза от площадки */
export function setPlaying(on: boolean): void {
  if ((!ya && !cg) || playing === on) return;
  playing = on;
  if (on) {
    ya?.features?.GameplayAPI?.start?.();
    cg?.game.gameplayStart();
  } else {
    ya?.features?.GameplayAPI?.stop?.();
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
