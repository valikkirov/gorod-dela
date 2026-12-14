// Аккаунт игрока на сайте: вход через Telegram и облачное сохранение на нашем сервере (server/account).
// В Telegram Mini App вход сам — по данным запуска. На сайте — кнопкой: переход на oauth.telegram.org и обратно
// с #tgAuthResult. Без входа игра работает как раньше — только в этом браузере.
// Позже сюда же — вход по почте и личный кабинет: аккаунт на сервере уже отдельный от способа входа.
import { initTelegram, isTelegram, telegramInitData } from './telegram';

const STAGING_HOST = import.meta.env.VITE_TG_LOGIN_HOST as string | undefined;
/** Адрес функции Yandex Cloud (.github/workflows/api.yml). Пусто — облако выключено */
const API = (import.meta.env.VITE_ACCOUNT_API as string | undefined) ?? (STAGING_HOST ? '' : 'https://functions.yandexcloud.net/d4ehvm179bg32jc616r3');
/** Числовой id @gorod_dela_bot — для входа через Telegram на сайте (не секрет: первая часть токена) */
export const ACCOUNT_API = API;
/** Числовой id @gorod_dela_bot — для входа через Telegram на сайте (не секрет: первая часть токена) */
const BOT_ID = (import.meta.env.VITE_TG_BOT_ID as string | undefined) ?? (STAGING_HOST ? '' : '9226918875');
const KEY = 'gorod-dela:account';

interface Session {
  token: string;
  name: string;
  telegramId?: string;
}

export const accountsOn = (): boolean => !!API;
/** Вход на сайте работает только на домене, привязанном к боту в @BotFather (/setdomain) */
const LOGIN_HOSTS = ['www.gorod-dela.ru', 'gorod-dela.ru'];
export const siteLoginOn = (): boolean => !!API && !!BOT_ID && (
  LOGIN_HOSTS.includes(location.hostname) ||
  (!!import.meta.env.VITE_ACCOUNT_API && !!import.meta.env.VITE_TG_BOT_ID && location.hostname === STAGING_HOST)
);

function session(): Session | null {
  try {
    const stored = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Session | null;
    return typeof stored?.token === 'string' && stored.token ? stored : null;
  } catch {
    return null;
  }
}

// Игра в открытой вкладке принадлежит сессии, выбранной при запуске платформы.
let active: Session | null = null;
let freshLogin = false;
let miniLaunch: string | null = null;
let cloudVersion: number | null | undefined;
let pendingWrite: Promise<void> | null = null;
export const isFreshLogin = (): boolean => freshLogin;
export const accountCloudVersion = (): number | null | undefined => cloudVersion;
export const accountName = (): string | null => active && session()?.token === active.token ? active.name || 'Telegram' : null;

/** Из подписанного токена берём только имя раздела в браузере. Сам токен проверяет сервер. */
export function accountStorageId(): string | null {
  try {
    const id = (JSON.parse(decodeBase64(active?.token.split('.')[0] ?? '')) as { a?: unknown }).a;
    return typeof id === 'string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id) ? id : null;
  } catch {
    return null;
  }
}

function decodeBase64(value: string): string {
  const bytes = Uint8Array.from(atob(value.replace(/-/g, '+').replace(/_/g, '/')), (char) => char.charCodeAt(0));
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
}

function miniUserId(data: string): string | undefined {
  try {
    const user = JSON.parse(new URLSearchParams(data).get('user') ?? 'null') as { id?: number } | null;
    return user?.id ? String(user.id) : undefined;
  } catch {
    return undefined;
  }
}

async function auth(body: unknown, telegramId: string | undefined, signal: AbortSignal): Promise<boolean> {
  const previous = session()?.token;
  const res = await fetch(`${API}?action=auth`, { method: 'POST', body: JSON.stringify(body), signal });
  if (res.status >= 500 || res.status === 429) throw new Error(`Сервер аккаунтов недоступен (${res.status})`);
  if (!res.ok) return false;
  const s = (await res.json()) as Session | null;
  if (typeof s?.token !== 'string' || !s.token) throw new Error('В ответе сервера нет сессии');
  signal.throwIfAborted();
  if (session()?.token !== previous) throw new Error('Сессия поменялась в другой вкладке');
  const verified = { token: s.token, name: s.name, telegramId };
  localStorage.setItem(KEY, JSON.stringify(verified));
  active = verified;
  freshLogin = true;
  return true;
}

/** До старта игры: вернулись со страницы входа Telegram или открыты в Mini App — входим */
export async function initAccount(signal: AbortSignal): Promise<boolean> {
  active = API ? session() : null;
  freshLogin = false;
  cloudVersion = undefined;
  miniLaunch = null;
  if (!API) return false;
  const m = location.hash.match(/tgAuthResult=([^&]+)/);
  if (m) {
    logout();
    active = null;
    let tg: { id?: number | string } | undefined;
    try {
      tg = JSON.parse(decodeBase64(decodeURIComponent(m[1]))) as { id?: number | string };
    } catch {
      /* испорченный ответ — играем без входа */
    }
    if (tg) await auth({ tg }, tg.id ? String(tg.id) : undefined, signal);
    signal.throwIfAborted();
    const remaining = location.hash.slice(1).split('&').filter((part) => !part.startsWith('tgAuthResult=')).join('&');
    history.replaceState(history.state, '', location.pathname + location.search + (remaining ? `#${remaining}` : ''));
  } else if (isTelegram()) {
    if (!telegramInitData()) await initTelegram();
    signal.throwIfAborted();
    miniLaunch = telegramInitData();
    if (miniLaunch) {
      const user = miniUserId(miniLaunch);
      if (!user || active?.telegramId !== user) {
        logout();
        active = null;
        await auth({ initData: miniLaunch }, user, signal);
      }
    }
  }
  return !!active;
}

/** Войти через Telegram на сайте: страница Telegram, потом обратно сюда */
export function loginWithTelegram(): void {
  if (!siteLoginOn()) return;
  const back = location.origin + location.pathname + location.search;
  const q = new URLSearchParams({ bot_id: BOT_ID, origin: location.origin, request_access: 'write', return_to: back });
  location.href = `https://oauth.telegram.org/auth?${q}`;
}

export function logout(): void {
  if (!active || session()?.token !== active.token) return;
  try {
    localStorage.removeItem(KEY);
  } catch {
    /* нечего чистить */
  }
}

async function call(action: 'save-v2' | 'save', method: string, body?: unknown, keepalive = false, signal?: AbortSignal): Promise<Response | null> {
  const s = active;
  if (!s || session()?.token !== s.token) return null;
  const res = await fetch(`${API}?action=${action}`, {
    method,
    headers: { authorization: `Bearer ${s.token}` },
    body: body === undefined ? undefined : JSON.stringify(body),
    cache: 'no-store',
    keepalive,
    signal,
  });
  // Сессия истекла или сервер её не знает — выходим, игра остаётся в браузере
  if (res.status === 401 && active === s) logout();
  return res;
}

interface CloudRead {
  save?: unknown;
  savedAt?: unknown;
  day?: unknown;
  deleted?: boolean;
  readOnly?: boolean;
}

/** Облако для platform.ts: как у площадок — прочитать и записать сжатое сохранение */
export const accountCloud = {
  async read(signal: AbortSignal): Promise<CloudRead> {
    let res = await call('save-v2', 'GET', undefined, false, signal);
    if (res?.status === 401 && miniLaunch && !session() && await auth({ initData: miniLaunch }, miniUserId(miniLaunch), signal)) {
      res = await call('save-v2', 'GET', undefined, false, signal);
    }
    signal.throwIfAborted();
    const error = res?.status === 404 ? (await res.json())?.error : undefined;
    if (error === 'none') {
      signal.throwIfAborted();
      cloudVersion = null;
      return {};
    }
    // Старый сервер знает save, но игнорирует baseSavedAt. Запись через него запрещена.
    const readOnly = error === 'unknown';
    if (readOnly) {
      res = await call('save', 'GET', undefined, false, signal);
      if (res?.status === 404 && (await res.json())?.error === 'none') return { readOnly };
    }
    if (!res?.ok) throw new Error(`Ошибка чтения облачной копии (${res?.status ?? 'нет сессии'})`);
    const data = (await res.json()) as CloudRead | null;
    signal.throwIfAborted();
    if (readOnly && data?.deleted === true) return { readOnly };
    if (typeof data?.save !== 'string' || !data.save) throw new Error('В ответе сервера нет облачной копии');
    if (typeof data.savedAt !== 'number' || !Number.isFinite(data.savedAt)) throw new Error('Нет версии облачной копии');
    if (!readOnly) cloudVersion = data.savedAt;
    return { save: data.save, savedAt: data.savedAt, day: data.day, readOnly };
  },
  async write(save: string | null, savedAt: number, urgent: boolean, day = 0): Promise<void> {
    const previous = pendingWrite;
    if (save !== null && previous) return;
    const owner = active;
    const write = async () => {
      if (!owner || active !== owner || cloudVersion === undefined) throw new Error('Нет проверенной версии облачной игры');
      const version = cloudVersion === null ? savedAt : Math.max(savedAt, cloudVersion + 1);
      const body = save === null ? { baseSavedAt: cloudVersion } : { save, savedAt: version, day, baseSavedAt: cloudVersion };
      // keepalive переживает закрытие вкладки, но берёт не больше 64 КБ
      const keepalive = urgent && (save?.length ?? 0) < 60_000;
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 6000);
      try {
        const res = await call('save-v2', save === null ? 'DELETE' : 'PUT', body, keepalive, controller.signal);
        if (!res?.ok || (await res.json())?.ok !== true) throw new Error('Облако не подтвердило изменение сохранения');
        if (active === owner) cloudVersion = save === null ? null : version;
      } finally {
        clearTimeout(timeout);
      }
    };
    // Сброс ждёт подтверждения текущей записи и использует её версию.
    const operation = previous ? previous.then(write) : write();
    pendingWrite = operation;
    try {
      await operation;
    } finally {
      if (pendingWrite === operation) pendingWrite = null;
    }
  },
};
