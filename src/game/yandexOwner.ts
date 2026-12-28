import { YaLedger } from './yaLedger';
import type { YaSdk } from './platform';
import type { YaPlayerData } from './yandexSave';
import { prepareYandexSdk } from './yandexSdk';
import { getLang } from '../sim/i18n';

type Player = Awaited<ReturnType<YaSdk['getPlayer']>>;

export function playerScope(player: Pick<Player,'getUniqueID'|'isAuthorized'>) {
  const id = player.getUniqueID();
  const signed = player.isAuthorized();
  if (typeof id !== 'string' || !id.trim() || typeof signed !== 'boolean') throw Error('Missing Yandex identity');
  return ':ya-owner:' + (signed ? 'user:' : 'guest:') + encodeURIComponent(id);
}

async function identify() {
  const sdk = await prepareYandexSdk();
  if (!sdk) throw Error('Yandex SDK unavailable');
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const player = await Promise.race([sdk.getPlayer(), new Promise<never>((_,reject) => {
      timer = setTimeout(() => reject(Error('Yandex identity timeout')), 6000);
    })]);
    return {player, scope: playerScope(player)};
  } finally { clearTimeout(timer); }
}

// A document is bound once. Never switch an existing queue to a new player.
export async function openYandexOwner(block: () => void) {
  const {scope} = await identify();
  let stopped = false;
  const invalidate = () => {
    if (!stopped) { stopped = true; block(); }
  };
  const check = async () => {
    if (stopped) throw Error('Expired Yandex session');
    try {
      const current = await identify();
      if (stopped || current.scope !== scope) throw Error('Yandex owner changed');
      return current.player;
    } catch (error) {
      invalidate();
      throw error;
    }
  };
  async function guarded<T>(call: (player: Player) => Promise<T>) {
    const player = await check();
    try {
      if (stopped || playerScope(player) !== scope) throw Error('Expired Yandex session');
    } catch (error) {
      invalidate();
      throw error;
    }
    try { return await call(player); }
    finally { await check(); }
  }
  const player: YaPlayerData = {
    getData: keys => guarded(p => p.getData(keys)),
    setData: (data,flush) => guarded(p => p.setData(data,flush)),
  };
  const refresh = () => { if (!document.hidden) void check().catch(() => {}); };
  window.addEventListener('pageshow',refresh);
  window.addEventListener('focus',refresh);
  document.addEventListener('visibilitychange',refresh);
  return {scope, player, check};
}

export function identityBlocked() {
  const en = getLang() === 'en';
  const dialog = document.createElement('dialog');
  dialog.className = 'save-recovery';
  dialog.dataset.saveBlocked = '';
  const message = document.createElement('p');
  message.textContent = en ? 'Account changed or unavailable. Saving stopped. Reload to verify the player.'
    : 'Аккаунт сменился или недоступен. Запись остановлена. Перезагрузите игру для проверки профиля.';
  const retry = document.createElement('button');
  retry.textContent = en ? 'Reload' : 'Перезагрузить';
  retry.onclick = () => location.reload();
  dialog.append(message,retry);
  dialog.oncancel = event => event.preventDefault();
  document.body.replaceChildren(dialog);
  dialog.showModal();
}

// A legacy row has no verifiable owner. Only the SDK's own copy can
// populate a new profile. Never offer previews of other local cities.
export async function separateLegacy(legacy: string, check: () => Promise<unknown>, ready: () => void) {
  const ledger = await YaLedger.open(legacy);
  const row = await ledger.read();
  if (!row?.raw && !row?.reset && localStorage.getItem(legacy) === null) return;
  const en = getLang() === 'en';
  const dialog = document.createElement('dialog');
  dialog.className = 'save-recovery';
  dialog.dataset.legacyOwner = '';
  const message = document.createElement('p');
  message.textContent = en
    ? 'An older save on this device has no verified owner. It will stay separate. Sign in with the original account and reload to check its cloud, or start a separate game.'
    : 'У старого города на устройстве не подтверждён владелец. Копия останется отдельно. Войдите в прежний аккаунт и перезагрузите игру для проверки облака или начните отдельную игру.';
  const reload = document.createElement('button');
  reload.textContent = en ? 'Reload' : 'Перезагрузить';
  reload.onclick = () => location.reload();
  const fresh = document.createElement('button');
  fresh.textContent = en ? 'Start a separate game' : 'Начать отдельную игру';
  fresh.dataset.separateGame = '';
  dialog.append(message,reload,fresh);
  dialog.oncancel = event => event.preventDefault();
  document.body.append(dialog);
  dialog.showModal();
  ready();
  await new Promise<void>(resolve => { fresh.onclick = () => resolve(); });
  await check();
  dialog.remove();
}
