import type { openYandexOwner } from './yandexOwner';
import { vkBackup } from './vkBackup';
import { client } from './clientSlot';
import { WebReplica } from './webReplica';
import { saveSlot } from './saveSlot';
import { restoreYandex } from './saveRecovery';
import { recordVkFailure, scopeDiagnostics, type VkStage } from './vkDiagnostics';
import { prepareYandexSdk } from './yandexSdk';
import { YandexSaveSync } from './yandexSave';
// Площадка, где запущена игра. Сайт — как раньше. Сборки для площадок (npm run build:yandex / build:vk /
// build:crazygames) подключают их SDK: «игра загружена», разметка геймплея (идёт / стоит), пауза по просьбе
// площадки и облачное сохранение, где оно есть. На площадках нет внешних ссылок, переноса файлом и испытания.
//   Яндекс Игры: yandex.ru/dev/games/doc/ru/concepts/requirements
//   ВКонтакте (VK Bridge): dev.vk.ru/ru/mini-apps/getting-started
//   CrazyGames (SDK v3): docs.crazygames.com/requirements/technical
import { compressToBase64, decompressFromBase64 } from 'lz-string';
import { accountCloud, webOwner, accountName } from './account';
import { IS_VK_QA, SAVE_KEY, STORAGE_NS, vkCloudKeys } from './vkQa';
import { chooseVkSave, vkProgress, vkInterval, VkWriteBudget, type VkProgress } from './vkProgress';
import { City } from '../sim/city';
import { canWriteVkCloud, commitVkChunks, joinVkChunks, parseVkChunkCount, splitVkChunks, type VkCloudReadState } from './vkCloudSafety';

export type Platform = 'web' | 'yandex' | 'vk' | 'crazygames';
export const PLATFORM = (import.meta.env.VITE_PLATFORM ?? 'web') as Platform;
export const IS_YANDEX = PLATFORM === 'yandex';
/** Игра на площадке: без внешних ссылок и всего, что уводит с неё */
export const IS_PORTAL = PLATFORM !== 'web';

interface YaPlayer {
  getUniqueID(): string;
  isAuthorized(): boolean;
  getData(keys?: string[]): Promise<Record<string, unknown>>;
  setData(data: Record<string, unknown>, flush?: boolean): Promise<void>;
}

export interface YaSdk {
  environment?: { i18n?: { lang?: string } };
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
  read(): Promise<{ count?: number; save?: unknown; savedAt?: unknown; day?: unknown }>;
  write(save: string | null, savedAt: number, urgent: boolean, day?: number, reviewed?: {save:string; day:number; at:number; json:string}): void;
}

let ya: YaSdk | null = null;
let yaSave: YandexSaveSync | undefined;
export const yandexSync = () => yaSave;
/** VK Bridge (только в сборке для ВКонтакте): облако, приглашения друзей */
let vkBridge: typeof import('@vkontakte/vk-bridge').default | null = null;
let cg: CgSdk | null = null;
let cloud: Cloud | null = null;
let web: WebReplica | undefined;
export const webConfirmed = () => web?.confirmed() ?? false;
/** Сохранение из облака, если оно новее местного (строка JSON) */
let cloudSave: string | null = null;
let onPause: (() => void) | null = null;
let onResume: (() => void) | null = null;

/** Местная метка времени последнего сохранения — чтобы выбрать, что новее: облако или браузер */
const STAMP = `${STORAGE_NS}:savedAt`;
/** День игры в последнем местном сохранении: при первом входе в аккаунт сравниваем, где игра дальше */
const STAMP_DAY = `${STORAGE_NS}:savedDay`;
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

function stamp(): number {
  try {
    return Number(localStorage.getItem(STAMP) ?? 0);
  } catch {
    return 0;
  }
}

let owner: Awaited<ReturnType<typeof openYandexOwner>> | undefined;
export function bindYandexOwner(session: NonNullable<typeof owner>) { owner = session; }

async function initYandex(): Promise<void> {
  ya = await prepareYandexSdk();
  if (!ya) return;
  ya.on('game_api_pause', () => onPause?.());
  ya.on('game_api_resume', () => { void owner?.check().then(() => onResume?.()).catch(() => {}); });
  if (!owner) return;
  const player = owner.player;
  if (new URLSearchParams(location.search).has('seed')) return;
  const slot = saveSlot(SAVE_KEY);
  if (!slot.active) return;
  yaSave = new YandexSaveSync(player, slot, SAVE_KEY, json => !!restoreYandex(json),
    () => window.dispatchEvent(new Event('ya-cloud-change')));
}

async function initCrazyGames(): Promise<void> {
  await loadScript('https://sdk.crazygames.com/crazygames-sdk-v3.js');
  const sdk = window.CrazyGames?.SDK;
  if (!sdk) return;
  await sdk.init();
  cg = sdk;
  cg.game.loadingStart();
  // Модуль данных CrazyGames: у вошедших игроков — на их сервере, у остальных — в браузере
  cloud = {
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
const VK_KEYS = vkCloudKeys(IS_VK_QA);
let vkEvery = IS_VK_QA ? vkInterval(0) : 300_000;
const budget = new VkWriteBudget();
let knownSave: string | null = null;
let verifiedJson: string | null = null;
let requestedJson: string | undefined;

// Do not present an older autosave receipt as confirmation of a queued
// manual snapshot while the latter is waiting for its local transaction.
export function requestVkConfirmation(json: string) {
  requestedJson = json;
  if (vkCloudReadState === 'synced') updateVkCloudStatus('ready');
  return () => { if (requestedJson === json) requestedJson = undefined; };
}
let verified: (VkProgress & { at: number }) | null = null;
export const lastVkSync = () => verified;
let queuedJson: string | null = null;
let delayed = false;
export const vkDelayed = () => delayed;

function backupVk(key: string, json: string) {
  localStorage.setItem(key, json);
  if (localStorage.getItem(key) !== json) throw new Error('VK backup failed');
}

let vkWriteQueue: Promise<void> = Promise.resolve();
let knownVkAt = 0;
// n=0 с меткой времени — подтверждённый сброс до первой записи нового города.
let resetAt = 0;
export function newVkRunId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return `vk_${resetAt}_` + Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
}

function matchesReset(progress: VkProgress): boolean {
  return !resetAt || !!progress.runId?.startsWith(`vk_${resetAt}_`);
}

let vkResetPending = false;
let vkResetExpired = false;
export let VK_CONFLICT_KEY = STORAGE_NS + ':vkConflict';
let vkCloudReadState: VkCloudReadState = 'pending';
let retryStage: VkStage | undefined;
export function vkRetryNote(): string {
  if (vkCloudReadState !== 'failed' || !retryStage || vkResetPending || vkResetExpired) return '';
  if (retryStage === 'before') return 'Не удалось прочитать облачную копию перед записью.';
  if (retryStage === 'verify') return 'VK не подтвердил сохранение при повторном чтении.';
  return 'Не удалось завершить запись в облако VK.';
}

function updateVkCloudStatus(status: VkCloudReadState): void {
  if (status === 'synced' && requestedJson !== undefined && verifiedJson !== requestedJson) status = 'ready';
  if (status !== 'failed') retryStage = undefined;
  vkCloudReadState = status;
  if (status === 'conflict') {
    try { localStorage.setItem(VK_CONFLICT_KEY, '1'); } catch { /* сеанс всё равно заблокирован */ }
  }
  if (typeof window !== 'undefined') window.dispatchEvent(new Event('vk-cloud-change'));
  if (IS_VK_QA && typeof document !== 'undefined') {
    // Только диагностический статус, без ключей, токенов или данных игрока.
    document.body?.setAttribute('data-vk-cloud-status',
      status === 'synced' ? 'запись проверена' : status === 'ready' ? (delayed ? 'запись отложена' : 'готово') : status === 'failed' ? 'ошибка' : status === 'conflict' ? 'конфликт' : 'проверка');
  }
}


let vkOwner: number | undefined;
let ownerValid = true;
async function checkVkOwner() {
  if (!vkOwner) return;
  const user = await vkBridge!.send('VKWebAppGetUserInfo');
  if (user.id !== vkOwner || !ownerValid) {
    ownerValid = false;
    client?.stop();
    location.reload();
    throw Error('VK account changed');
  }
}

export async function identifyOwner() {
  if (PLATFORM === 'web') return webOwner();
  const { default: bridge } = await import('@vkontakte/vk-bridge');
  await bridge.send('VKWebAppInit');
  const {id} = await bridge.send('VKWebAppGetUserInfo');
  if (!Number.isSafeInteger(id) || id <= 0) throw Error('No VK user');
  vkOwner = id;
  vkBridge = bridge;
  VK_CONFLICT_KEY = SAVE_KEY + ':vk-' + id + ':vkConflict';
  scopeDiagnostics('vk-' + id);
  return {id:'vk-' + id, current:() => ownerValid};
}

async function initVk(): Promise<void> {
  const { default: bridge } = await import('@vkontakte/vk-bridge');
  if (!vkBridge) await bridge.send('VKWebAppInit');
  vkBridge = bridge;
  const get = async (keys: string[]): Promise<Record<string, string>> => {
    const out: Record<string, string> = {};
    for (let i = 0; i < keys.length; i += 20) {
      const r = await bridge.send('VKWebAppStorageGet', { keys: keys.slice(i, i + 20) });
      for (const { key, value } of r.keys) out[key] = value;
    }
    if (keys.some(key => typeof out[key] !== 'string')) throw new Error('Missing VK storage key');
    return out;
  };

  // Облако ВКонтакте: одно и то же у игрока на телефоне, в приложении и на vk.com
  cloud = {
    read: async () => {
      // Bracket the complete read. Never expose intermediate chunks to a
      // different profile. Destructive writes still verify every single key.
      await checkVkOwner();
      const head = await get([VK_KEYS.n, VK_KEYS.at, VK_KEYS.day]);
      const n = parseVkChunkCount(head[VK_KEYS.n]);
      if (!n) {
        if (head[VK_KEYS.day] && Number(head[VK_KEYS.day]) !== 0) throw new Error('Incomplete VK header');
        await checkVkOwner();
        return { count: 0, savedAt: head[VK_KEYS.at], day: head[VK_KEYS.day] };
      }
      const parts = await get(Array.from({ length: n }, (_, i) => VK_KEYS.part(i)));
      const save = joinVkChunks(
        Array.from({ length: n }, (_, i) => parts[VK_KEYS.part(i)]),
        n,
      );
      const after = await get([VK_KEYS.n, VK_KEYS.at, VK_KEYS.day]);
      if (Object.keys(head).some(key => head[key] !== after[key])) throw new Error('VK save changed during read');
      await checkVkOwner();
      return { count: n, save, savedAt: head[VK_KEYS.at], day: head[VK_KEYS.day] };
    },
    write: (save, savedAt, urgent, day, reviewed) => {
      if (!canWriteVkCloud(vkCloudReadState)) return;
      // Каждая запись дождётся предыдущей, чтобы короткий pagehide не смешал
      // разные версии одной игры с конкурирующими StorageSet.
      let stage: VkStage = 'before';
      vkWriteQueue = vkWriteQueue.then(async () => {
        if (vkResetExpired || !canWriteVkCloud(vkCloudReadState)) return;
        // Повторно читаем содержимое, включая случай одинаковых меток двух устройств.
        const current = await cloud!.read();
        if (vkResetExpired || !canWriteVkCloud(vkCloudReadState)) return;
        const previous = typeof current.save === 'string' ? current.save : null;
        const remoteCount = current.count ?? 0;
        if (reviewed) {
          if (previous !== reviewed.save || Number(current.savedAt) !== reviewed.at || Number(current.day) !== reviewed.day) {
            updateVkCloudStatus('conflict');
            return;
          }
          knownSave = previous;
          knownVkAt = reviewed.at;
        } else if (previous !== knownSave || Number(current.savedAt ?? 0) !== knownVkAt) {
          updateVkCloudStatus('conflict');
          return;
        }
        stage = 'prepare';
        const json = save === null ? null : decompressFromBase64(save);
        const progress = json === null ? null : vkProgress(json, day);
        if (!previous && progress && !matchesReset(progress)) {
          updateVkCloudStatus('conflict');
          return;
        }
        if (previous && progress) {
          const prior = vkProgress(decompressFromBase64(previous), Number(current.day));
          // Исключение действует только для одной записи после сравнения именно этой копии.
          const differentRun = prior.runId !== progress.runId && reviewed?.save !== previous;
          if (differentRun || progress.time < prior.time || prior.seed !== progress.seed) {
            updateVkCloudStatus('conflict');
            return;
          }
          // The queue owns the fresh comparison. Persist both local copies only
          // after the exact reviewed generation has been verified under lock.
          if (reviewed && json) {
            backupVk((client?.key ?? SAVE_KEY) + ':before-vk-upload', reviewed.json);
            if (client) await client.commit(json);
            else backupVk(SAVE_KEY, json);
          }
          if (save === previous) {
            verifiedJson = json;
            verified = { ...progress, at: Date.now() };
            delayed = false;
            updateVkCloudStatus('synced');
            return;
          }
        }
        const chunks = save === null ? [] : splitVkChunks(save, VK_CHUNK);
        const parts = Math.max(chunks.length, remoteCount);
        const backup = previous ? vkBackup(VK_KEYS.n + '_prev_',previous,knownVkAt,Number(current.day),VK_CHUNK) : null;
        const cost = parts + (backup?.cost ?? 0);
        if (IS_VK_QA) {
          vkEvery = vkInterval(cost);
          if (save !== null && !budget.reserve(Date.now(), cost + 3, urgent)) {
            delayed = true;
            updateVkCloudStatus('ready');
            return;
          }
        }
        if (savedAt <= knownVkAt) savedAt = knownVkAt + 1;
        stage = save === null ? 'reset' : 'write';
        const set = async (key: string, value: string) => {
          await checkVkOwner();
          client?.assertCurrent();
          if (vkResetExpired) throw Error('Expired VK operation');
          return bridge.send('VKWebAppStorageSet', { key, value });
        };
        if (backup) {
          await backup.stage(set,get);
          const fresh = await cloud!.read();
          if (fresh.save !== previous || Number(fresh.savedAt) !== knownVkAt || fresh.day !== current.day) {
            updateVkCloudStatus('conflict');
            return;
          }
        }
        await commitVkChunks(
          set,
          VK_KEYS,
          chunks,
          remoteCount,
          savedAt,
          day ?? 0,
        );
        stage = save === null ? 'resetVerify' : 'verify';
        // Подтверждение StorageSet недостаточно: VK Bridge иногда отвечает
        // до того, как все ключи доступны при следующем чтении.
        // Перечитываем только своё QA/обычное пространство ключей через Bridge.
        if (save !== null) {
          if (!cloud) throw new Error('VK cloud missing during readback');
          const readback = await cloud.read();
          if (readback.save !== save || Number(readback.savedAt) !== savedAt || Number(readback.day) !== Number(day ?? 0)) {
            throw new Error('VK cloud verification mismatch');
          }
        }
        if (save === null) {
          const check = await get([VK_KEYS.n, VK_KEYS.at, VK_KEYS.day]);
          await checkVkOwner();
          if (check[VK_KEYS.n] !== '0' || check[VK_KEYS.day] !== '0' || check[VK_KEYS.at] !== String(savedAt)) {
            throw new Error('VK reset verification mismatch');
          }
        }
        if (vkResetExpired) return;
        knownSave = save;
        verifiedJson = json;
        knownVkAt = savedAt;
        delayed = false;
        verified = progress && { ...progress, at: Date.now() };
        updateVkCloudStatus('synced');
      }).catch(error => {
        retryStage = save !== null && !reviewed ? stage : undefined;
        if (IS_VK_QA) recordVkFailure(stage, error);
        updateVkCloudStatus('failed');
      });
    },
  };
  // Приложение ВКонтакте свернули или открыли поверх другой экран — игра на паузе
  bridge.subscribe((e) => {
    if (e.detail.type === 'VKWebAppViewHide') onPause?.();
    if (e.detail.type === 'VKWebAppViewRestore') void checkVkOwner().then(() => onResume?.()).catch(() => client?.stop());
  });
}

/**
 * Подключить площадку до старта игры. На сайте — сразу. На площадках — SDK и облачное сохранение
 * (если оно новее, чем в этом браузере). Ошибки SDK игру не ломают: она идёт с местным сохранением.
 */
export async function initPlatform(): Promise<void> {
  if (PLATFORM === 'yandex') {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([initYandex(), new Promise<never>((_, reject) => { timer = setTimeout(() => reject(Error('Yandex init timeout')), 8000); })]);
      cloudSave = await yaSave?.start() ?? null;
    } catch { /* local only; no writer without verified start */ }
    finally { clearTimeout(timer); }
    return;
  }
  if (PLATFORM === 'web') {
    // Сайт: облако — если игрок вошёл через Telegram (в Mini App — сам)
    try {
      if (!accountName()) return;
      if (!client) return;
      web = new WebReplica(client,accountCloud());
      await web.start();
    } catch {
      /* сервер недоступен — играем с местным сохранением */
    }
    return;
  }
  let startup: VkStage = 'init';
  if (PLATFORM === 'vk') updateVkCloudStatus('pending');
  try {
    // SDK может не ответить (игра открыта вне площадки) — ждём не дольше 6 секунд и играем без него
    const init = PLATFORM === 'crazygames' ? initCrazyGames() : initVk();
    await Promise.race([init, new Promise((_, reject) => setTimeout(() => reject(new Error('init timeout')), PLATFORM === 'vk' ? 12000 : 6000))]);
    if (!cloud) {
      if (PLATFORM === 'vk') updateVkCloudStatus('failed');
      return;
    }
    // Новый предел ожидания нужен только VK; не меняем поведение SDK других площадок.
    startup = 'read';
    const data = PLATFORM === 'vk'
      ? await Promise.race([
          cloud.read(),
          new Promise<never>((_, reject) => setTimeout(() => reject(new Error('VK cloud read timeout')), 12000)),
        ])
      : await cloud.read();
    if (PLATFORM === 'vk') {
      startup = 'restore';
      if (typeof data.save === 'string') {
        // Пустая/повреждённая копия — ошибка чтения. Не открываем путь перезаписи.
        const decoded = decompressFromBase64(data.save);
        const at = Number(data.savedAt);
        if (!decoded || !Number.isSafeInteger(at) || at <= 0 || !City.restore(JSON.parse(decoded))) {
          throw new Error('Invalid VK cloud save');
        }
        const local = localStorage.getItem(client?.key ?? SAVE_KEY);
        const choice = chooseVkSave(local, decoded, Number(data.day));
        if (localStorage.getItem(VK_CONFLICT_KEY) || choice === 'conflict') {
          updateVkCloudStatus('conflict');
          return;
        }
        if (choice === 'cloud') {
          if (local) backupVk((client?.key ?? SAVE_KEY) + ':before-vk-load', local);
          cloudSave = decoded;
        } else if (choice === 'local') {
          backupVk((client?.key ?? SAVE_KEY) + ':before-vk-upload', decoded);
        }
        knownSave = data.save;
        knownVkAt = at;
        if (choice === 'cloud' || choice === 'same') {
          verifiedJson = decoded;
          verified = { ...vkProgress(decoded), at };
          lastCloud = Date.now();
        }
      }
      // Если пустое облако подтвердилось при новом запуске, нечего загружать.
      if (typeof data.save !== 'string') {
        knownVkAt = Number(data.savedAt || 0);
        if (!Number.isSafeInteger(knownVkAt) || knownVkAt < 0) throw new Error('Invalid VK reset marker');
        resetAt = knownVkAt;
        const local = localStorage.getItem(client?.key ?? SAVE_KEY);
        if (resetAt && local && !matchesReset(vkProgress(local))) {
          updateVkCloudStatus('conflict');
          return;
        }
        localStorage.removeItem(VK_CONFLICT_KEY);
      }
      updateVkCloudStatus('ready');
    } else {
      const at = Number(data.savedAt ?? 0);
      if (typeof data.save === 'string' && at > stamp()) cloudSave = decompressFromBase64(data.save) || null;
    }
  } catch (error) {
    if (IS_VK_QA) recordVkFailure(startup, error);
    // Чтение облака не подтверждено: локальная игра допустима, облачная запись запрещена.
    if (PLATFORM === 'vk') updateVkCloudStatus('failed');
  }
}

/** Облачное сохранение новее местного: его и загружаем (один раз) */
export function takeCloudSave(): string | null {
  const s = cloudSave;
  cloudSave = null;
  return s;
}

let lastCloud = 0;

/** Записали игру в браузер: отметить время и раз в минуту (и при сворачивании) — в облако */
export function savedLocally(json: string, urgent = false, day = 0, manual = false): void | Promise<unknown> {
  if (PLATFORM === 'yandex') return; // Yandex writes run inside saveSlot in saveGame.
  const now = Date.now();
  if (client) {
    client.assertCurrent();
    if (client.baseline !== json) throw Error('Local write required');
    if (PLATFORM === 'web') {
      if (!web || (!urgent && now - lastCloud < 60000)) return;
      lastCloud = now;
      return web.sync(json,urgent);
    }
  } else if (PLATFORM === 'crazygames') {
    try {
      localStorage.setItem(STAMP, String(now));
      localStorage.setItem(STAMP_DAY, String(day));
    } catch { /* local storage unavailable */ }
  }
  if (vkResetPending) return;
  if (PLATFORM === 'vk' && vkCloudReadState === 'synced' && json !== verifiedJson) updateVkCloudStatus('ready');
  if (!cloud || (PLATFORM === 'vk' && !canWriteVkCloud(vkCloudReadState)) || (!urgent && now - lastCloud < (PLATFORM === 'vk' ? vkEvery : 60_000))) return;
  if (PLATFORM === 'vk') {
    if (queuedJson === json && !manual) return;
    if (!urgent && !queuedJson && verifiedJson === json) return;
    queuedJson = json;
    lastCloud = now;
    cloud.write(compressToBase64(json), now, urgent, day);
    const pending = vkWriteQueue;
    return pending.then(() => { if (pending === vkWriteQueue) queuedJson = null; });
  }
  lastCloud = now;
  // Лимит Яндекса — 200 КБ на игрока: сжатое сохранение в 5–10 раз меньше
  cloud.write(compressToBase64(json), now, urgent, day);
}

/** «Начать заново»: стереть и облачное сохранение, иначе на другом устройстве вернётся старая игра */
export async function clearCloud(): Promise<boolean> {
  if (PLATFORM === 'yandex') {
    // reset has bounded SDK calls. Keep the lock until its final storage mutation.
    return !!yaSave && saveSlot(SAVE_KEY).active && await yaSave.reset();
  }
  if (PLATFORM === 'web') return web ? web.sync(null,true) : !accountName();
  if (PLATFORM !== 'vk') {
    cloud?.write(null, Date.now(), true);
    return true;
  }
  if (vkResetPending || !cloud || !canWriteVkCloud(vkStatus())) return false;
  // Не разрешаем pagehide или таймеру вернуть старый город следом за очисткой.
  vkResetPending = true;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    cloud.write(null, Date.now(), true);
    await Promise.race([
      vkWriteQueue,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('VK reset timeout')), 15000);
      }),
    ]);
    return vkStatus() === 'synced' && knownSave === null;
  } catch (error) {
    if (IS_VK_QA) recordVkFailure('reset', error);
    vkResetExpired = true;
    updateVkCloudStatus('failed');
    return false;
  } finally {
    clearTimeout(timer);
    // При отсутствии ответа запись могла остаться в очереди. До перезапуска
    // не разрешаем выгрузку старого города поверх возможного сброса.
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
  if (IS_VK_QA || !vkBridge) return false;
  try {
    await vkBridge.send('VKWebAppShowInviteBox', {});
    return true;
  } catch {
    return false;
  }
}

/** Можно позвать друзей средствами площадки */
export const canInviteFriends = (): boolean => !IS_VK_QA && !!vkBridge;


export function vkStatus(): VkCloudReadState {
  return vkCloudReadState;
}

/** Повтор после успешного старта. Очередь сверяет копию перед записью. */
export async function retryVkSnapshot(json: string, day: number): Promise<boolean> {
  if (!vkRetryNote() || !cloud || PLATFORM !== 'vk') return false;
  await vkWriteQueue;
  if (!vkRetryNote()) return false;
  updateVkCloudStatus('ready');
  return uploadVkSnapshot(json, day);
}

export async function uploadVkSnapshot(json: string, day: number): Promise<boolean> {
  if (vkResetPending || PLATFORM !== 'vk' || !cloud || !canWriteVkCloud(vkCloudReadState)) return false;
  savedLocally(json, true, day, true);
  await vkWriteQueue;
  return vkStatus() === 'synced' && verifiedJson === json;
}

export class VkResetAwaitingSave extends Error {}

/** Ошибка чтения не снимает блокировку записи. */
export async function readVkConflict() {
  if (PLATFORM !== 'vk' || !cloud || vkStatus() !== 'conflict') throw new Error('No VK conflict');
  const data = await cloud.read();
  const day = Number(data.day);
  const at = Number(data.savedAt);
  if (data.count === 0 && day === 0 && Number.isSafeInteger(at) && at > 0) {
    throw new VkResetAwaitingSave();
  }
  const json = typeof data.save === 'string' && decompressFromBase64(data.save);
  if (!json || !Number.isSafeInteger(day) || day < 1 || !Number.isSafeInteger(at) || at <= 0) {
    throw new Error('Invalid VK snapshot');
  }
  return { json, day, at };
}

/** Явный выбор локальной версии после сравнения. Старший облачный город не замещаем. */
export async function keepVkLocal(expected: Awaited<ReturnType<typeof readVkConflict>>, json: string) {
  if (!cloud || vkResetPending || vkStatus() !== 'conflict') return false;
  const local = vkProgress(json);
  const remote = vkProgress(expected.json, expected.day);
  if (local.seed !== remote.seed || local.time < remote.time) return false;
  const reviewed = {...expected,save:compressToBase64(expected.json)};
  updateVkCloudStatus('ready');
  // Queue preflight compares all fields. Backup, pre-overwrite recheck and
  // readback stay in the same critical section, including every owner guard.
  cloud.write(compressToBase64(json), Date.now(), true, local.day, reviewed);
  await vkWriteQueue;
  const ok = vkStatus() === 'synced' && verifiedJson === json;
  if (ok) localStorage.removeItem(VK_CONFLICT_KEY);
  else updateVkCloudStatus('conflict');
  return ok;
}
