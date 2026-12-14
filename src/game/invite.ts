// «Позвать друга»: у игрока своя ссылка с кодом (ref). Друг по ней пришёл и открыл первое заведение — сервер
// аккаунтов (server/account, ?action=invite) засчитывает его игроку. За каждого друга на «Гирлянде дружбы»
// прибавляется фонарик (+1 уюта), до пяти; у самого друга сразу появляется гирлянда с одним фонариком.
// Только сайт (и Telegram) и ВК: на Яндексе и CrazyGames внешних ссылок нет.
import type { City } from '../sim/city';
import { FRIENDS } from '../sim/interior';
import { L } from '../sim/i18n';
import { ACCOUNT_API } from './account';
import { goal, goalOnce, visitor } from './metrika';
import { CLOUD_SAVES, PLATFORM } from './platform';
import { isTelegram } from './telegram';

const INVITED = 'gorod-dela:invited';
const SITE = 'https://www.gorod-dela.ru';

export const invitesOn = (): boolean => CLOUD_SAVES && !!ACCOUNT_API && (PLATFORM === 'web' || PLATFORM === 'vk');

const read = (k: string): string | null => {
  try {
    return localStorage.getItem(k);
  } catch {
    return null;
  }
};

/** Пришёл ли игрок по приглашению и уже открыл заведение: тогда у него фонарик-подарок */
const wasInvited = (): boolean => read(INVITED) === '1';

/** Ссылка-приглашение: туда же, где играет сам игрок */
export function inviteLink(): string {
  const id = visitor().id;
  if (PLATFORM === 'vk') return `https://vk.com/app54881745#ref=${id}`;
  if (isTelegram()) return `https://t.me/gorod_dela_bot?startapp=ref_${id}`;
  return `${SITE}/?ref=${id}&utm_source=invite&utm_medium=friend`;
}

export type InviteResult = 'shared' | 'copied' | 'cancelled';

/** Отправить приглашение: ВК — окно «Поделиться», телефон — системное меню, иначе — ссылка в буфер */
export async function sendInvite(): Promise<InviteResult> {
  const url = inviteLink();
  const text = L('Открой своё кафе в «Городе дела» — живой город, где каждый гость со своим характером. Играем вместе?');
  let result: InviteResult = 'cancelled';
  if (PLATFORM === 'vk') {
    try {
      const { default: bridge } = await import('@vkontakte/vk-bridge');
      await bridge.send('VKWebAppShare', { link: url });
      result = 'shared';
    } catch {
      result = 'cancelled';
    }
  } else if (navigator.share) {
    try {
      await navigator.share({ title: L('Город дела'), text, url });
      result = 'shared';
    } catch {
      result = 'cancelled';
    }
  } else {
    try {
      await navigator.clipboard.writeText(`${text} ${url}`);
      result = 'copied';
    } catch {
      result = 'cancelled';
    }
  }
  if (result !== 'cancelled') goal('invite_sent', { how: result, platform: PLATFORM });
  return result;
}

/** Друг открыл первое заведение: засчитать его тому, кто позвал, и выдать фонарик-подарок */
export function friendOpened(city: City): void {
  if (!invitesOn()) return;
  const ref = visitor().source.ref;
  if (!ref || wasInvited()) return;
  try {
    localStorage.setItem(INVITED, '1');
  } catch {
    /* без хранилища — подарок только на эту игру */
  }
  goalOnce('invite_accepted', { platform: PLATFORM });
  city.setFriends(Math.max(city.friends, 1));
  void fetch(`${ACCOUNT_API}?action=invite`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ref, friend: visitor().id }),
  }).catch(() => {});
}

/** Сколько фонариков положено: друзья игрока плюс подарок, если сам пришёл по приглашению */
export async function checkFriends(city: City): Promise<number> {
  if (!invitesOn()) return 0;
  try {
    const res = await fetch(`${ACCOUNT_API}?action=invites&ref=${visitor().id}`);
    if (!res.ok) return 0;
    const { count } = (await res.json()) as { count?: number };
    const before = city.friends;
    city.setFriends(Math.min(FRIENDS.max, (count ?? 0) + (wasInvited() ? 1 : 0)));
    return city.friends - before;
  } catch {
    return 0;
  }
}
