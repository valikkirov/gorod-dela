// Аккаунт игрока на сайте: вход через Telegram и облачное сохранение на нашем сервере (server/account).
// В Telegram Mini App вход сам — по данным запуска. На сайте — кнопкой: переход на oauth.telegram.org и обратно
// с #tgAuthResult. Без входа игра работает как раньше — только в этом браузере.
// Позже сюда же — вход по почте и личный кабинет: аккаунт на сервере уже отдельный от способа входа.
import { telegramInitData } from './telegram';

/** Адрес функции Yandex Cloud (.github/workflows/api.yml). Пусто — облако выключено */
const API = (import.meta.env.VITE_ACCOUNT_API as string | undefined) ?? 'https://functions.yandexcloud.net/d4ehvm179bg32jc616r3';
/** Числовой id @gorod_dela_bot — для входа через Telegram на сайте (не секрет: первая часть токена) */
export const ACCOUNT_API = API;
/** Числовой id @gorod_dela_bot — для входа через Telegram на сайте (не секрет: первая часть токена) */
const BOT_ID = (import.meta.env.VITE_TG_BOT_ID as string | undefined) ?? '9226918875';
const KEY = 'gorod-dela:account';

interface Session {
  token: string;
  name: string;
}

export const accountsOn = (): boolean => !!API;
/** Вход на сайте работает только на домене, привязанном к боту в @BotFather (/setdomain) */
const LOGIN_HOSTS = ['www.gorod-dela.ru', 'gorod-dela.ru'];
export const siteLoginOn = (): boolean => !!API && !!BOT_ID && LOGIN_HOSTS.includes(location.hostname);

function session(): Session | null {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? 'null') as Session | null;
  } catch {
    return null;
  }
}

export function accountGuard() {
  const identity = localStorage.getItem(KEY);
  return () => identity === localStorage.getItem(KEY);
}

export const accountName = (): string | null => session()?.name ?? null;

/** Вход только что: облако и браузер могут хранить разные игры — тогда берём ту, где больше дней */
let freshLogin = false;
export const isFreshLogin = (): boolean => freshLogin;

async function auth(body: unknown): Promise<boolean> {
  try {
    const res = await fetch(`${API}?action=auth`, { method: 'POST', body: JSON.stringify(body), signal: AbortSignal.timeout(5500) });
    if (!res.ok) return false;
    const s = (await res.json()) as Session;
    localStorage.setItem(KEY, JSON.stringify({ token: s.token, name: s.name }));
    freshLogin = true;
    return true;
  } catch {
    return false;
  }
}

/** До старта игры: вернулись со страницы входа Telegram или открыты в Mini App — входим */
export async function initAccount(): Promise<boolean> {
  if (!API) return false;
  const m = location.hash.match(/tgAuthResult=([^&]+)/);
  if (m) {
    history.replaceState(null, '', location.pathname + location.search);
    try {
      const tg = JSON.parse(atob(m[1].replace(/-/g, '+').replace(/_/g, '/'))) as Record<string, unknown>;
      if (!await auth({ tg })) throw Error('Login failed');
    } catch {
      throw Error('Unconfirmed account');
    }
  } else {
    const initData = telegramInitData();
    if (initData && !await auth({ initData })) throw Error('Unconfirmed Telegram account');
  }
  return !!session();
}

/** Войти через Telegram на сайте: страница Telegram, потом обратно сюда */
export function loginWithTelegram(): void {
  const back = location.origin + location.pathname + location.search;
  const q = new URLSearchParams({ bot_id: BOT_ID, origin: location.origin, request_access: 'write', return_to: back });
  location.href = `https://oauth.telegram.org/auth?${q}`;
}

export function logout(): void {
  try {
    localStorage.removeItem(KEY);
  } catch {
    /* нечего чистить */
  }
}


// Bind a cloud connection to one login. Never let a queued write follow an
// account change in another tab, or a late 401 sign out the new account.
export function accountCloud() {
  const token = session()?.token;
  if (!token) throw Error('No account');
  async function call(method: string, body?: unknown, keepalive = false) {
    if (session()?.token !== token) throw Error('Account changed');
    const res = await fetch(`${API}?action=save`, {
      method, headers: { authorization: `Bearer ${token}` },
      body: body === undefined ? undefined : JSON.stringify(body),
      keepalive, signal: AbortSignal.timeout(8000),
    });
    if (session()?.token !== token) throw Error('Account changed');
    if (res.status === 401) logout();
    if (method === 'GET' && res.status === 404 && (await res.json()).error === 'none') return null;
    if (!res.ok) throw Error('Account sync failed');
    return res.json();
  }
  return {
    read: () => call('GET'),
    async write(data: { save: string; savedAt: number; day: number } | null, urgent: boolean) {
      const result = await call(data ? 'PUT' : 'DELETE', data ?? undefined, urgent && (data?.save.length ?? 0) < 60000);
      if (!result?.ok) throw Error('Account write not acknowledged');
    },
  };
}

// Use the stable account id only after the existing authenticated GET verified
// this exact session (including the authenticated "no save" response).
export async function webOwner() {
  const signedIn = await initAccount();
  const current = accountGuard();
  if (!signedIn) {
    if (localStorage.getItem(KEY)) throw Error('Invalid account');
    return {id:'guest', current};
  }
  const token = session()?.token;
  if (!token) throw Error('Missing session');
  await accountCloud().read();
  if (!current()) throw Error('Account changed');
  const body = token.split('.')[0].replace(/-/g,'+').replace(/_/g,'/');
  const {a} = JSON.parse(atob(body));
  if (typeof a !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(a)) throw Error('Invalid owner');
  return {id:'web-' + a,current};
}
