import { KIND_TITLE, REJECT_LABEL, type DayReport, type ItemKind, type RejectReason } from '../sim/cafe';
import { isWeekend, weekday, WEEKDAY_FULL } from '../sim/clock';
import { formatMoney, equipmentFor, EQUIPMENT, type EquipmentId } from '../sim/economy';
import { L, tr } from '../sim/i18n';

export type Destination = 'hours' | 'staff' | 'menu' | 'stock' | 'ads' | 'guests' | 'overview' | 'map';
type Facts = Pick<DayReport, 'missed' | 'missingKinds' | 'guests' | 'profit'>;
export function advice(r: Facts, kinds: readonly ItemKind[], equipment: readonly EquipmentId[]) {
  const missing = (Object.entries(r.missingKinds) as [ItemKind, number][]).sort((a, b) => b[1] - a[1])[0];
  const unavailable = missing && !kinds.includes(missing[0]);
  const choices: Partial<Record<RejectReason, [Destination, string]>> = {
    closed: ['hours', L('Посмотреть график')],
    queue: ['staff', L('Проверить смены')],
    'no-time': ['staff', L('Проверить смены')],
    'no-staff': ['staff', L('Проверить смены')],
    'no-item': ['menu', L('Изучить меню')],
    expensive: ['menu', L('Сравнить цены')],
    'out-of-stock': ['stock', L('Открыть склад')],
    unaware: ['ads', L('Реклама')],
    rival: ['overview', L('Посмотреть конкурента')],
    taste: ['guests', L('Изучить предпочтения')],
    'off-route': ['map', L('К карте')],
  };
  if (unavailable) delete choices['no-item'];
  const ranked = (Object.entries(r.missed) as [RejectReason, number][])
    .filter(([k, n]) => n > 0 && !['not-open', 'mood'].includes(k))
    .sort(([a, x], [b, y]) => y - x || Number(!!choices[b]) - Number(!!choices[a]));
  const [cause, n] = ranked[0] ?? [];
  const action = ranked.find(([k]) => choices[k]);
  const [to, label] = action
    ? choices[action[0]]!
    : !r.guests
      ? choices.closed!
      : !cause
        ? choices['out-of-stock']!
        : [];
  let detail = cause
    ? REJECT_LABEL[cause] + ' · ' + L('Случаев:') + ' ' + n
    : r.guests
      ? L('Что покупали чаще? Проверь запас на следующую смену.')
      : L('Сегодня без заказов. Проверим часы работы?');
  if (cause === 'no-item' && missing) {
    const need = equipmentFor(missing[0]);
    detail = KIND_TITLE[missing[0]] + ' · ' + missing[1] + '. ';
    if (unavailable) detail += L('Здесь такое не приготовить. Запомним спрос для будущей точки.');
    else if (need && !equipment.includes(need)) detail += L('Нужно оборудование') + ' · ' + EQUIPMENT[need].name;
    else detail += L('Сравни спрос с ассортиментом.');
  }
  if (action && action[0] !== cause) detail += ' · ' + REJECT_LABEL[action[0]] + ' — ' + action[1];
  if (cause === 'unaware') detail += '. ' + L('Сколько жителей уже слышали о нас? Сверим после следующей смены.');
  if (cause === 'closed') detail += '. ' + L('Сравни поток с расходами на смену.');
  if (cause === 'queue' || cause === 'no-time') detail += '. ' + L('Кто работал в часы пик?');
  const result =
    r.profit < 0
      ? tr`Расходы выше выручки на ${formatMoney(-r.profit)}.`
      : r.profit === 0
        ? L('Вышли в ноль.')
        : tr`После расходов осталось ${formatMoney(r.profit)}.`;
  return { cause, n, to, label, detail, result };
}

export function nextTarget(day: number, works: (day: number) => boolean, regular: number, weekend: number) {
  for (let i = 1; i <= 7; i++) {
    const d = day + i;
    if (works(weekday(d))) return tr`Цель на ${WEEKDAY_FULL[weekday(d)]}: ${isWeekend(d) ? weekend : regular} порц.`;
  }
  return L('Нет рабочих дней в графике.');
}
