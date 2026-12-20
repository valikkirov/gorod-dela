import type { DayReport } from '../sim/cafe';
import { formatMoney } from '../sim/economy';
import { L, tr } from '../sim/i18n';
import { MARINA, LESHA, ZINAIDA } from '../sim/regulars';
import type { HeroId } from '../sim/heroes';

type Shift = Pick<DayReport, 'day' | 'opened' | 'dayOff' | 'profit' | 'writtenOff' | 'missed' | 'newAware' | 'noSeat' | 'currency'>;
type Note = { id: HeroId; name: string; line: string };

/** Retrospective only. Reopening the overview or loading a save cannot reroll the speaker. */
export function neighborNote(reports: readonly Shift[], today: number): Note | undefined {
  const r = reports.at(-1);
  if (!r?.opened || r.dayOff || r.day !== today - 1) return;
  const first = reports.find(x => x.opened)!;
  const offset = r.day - first.day - 1;
  if (offset < 0 || offset % 3 !== 0) return;
  const previous = reports.at(-2);
  const turnaround = previous?.opened && !previous.dayOff && previous.day === r.day - 1 &&
    previous.profit < 0 && r.profit > 0;
  const amount = (n: number) => formatMoney(n, r.currency);
  const choices: Array<Note | undefined> = [
    (r.newAware?.word ?? 0) > 0 ? {
      id: 'zinaida', name: ZINAIDA,
      line: L('Вчера о вас узнали от знакомых. Вот так, за чашкой чая, и расходятся новости!'),
    } : undefined,
    (r.missed?.queue ?? 0) >= 3 ? {
      id: 'lesha', name: LESHA,
      line: L('Вчера из-за очереди ушли гости. У нас между парами десять минут, а кофе хочется горячим!'),
    } : undefined,
    turnaround || r.writtenOff > 0 ? {
      id: 'marina', name: MARINA,
      line: turnaround ? tr`После убытка вышли в плюс. Вчера заработали ${amount(r.profit)}.`
        : tr`Вчера списали продуктов на ${amount(r.writtenOff)}. Что осталось к закрытию?`,
    } : undefined,
    (r.noSeat ?? 0) > 0 ? {
      id: 'architect', name: L('Архитектор'),
      line: L('Вчера мест в зале не хватило. Кто-то взял заказ с собой, а хотел посидеть. Куда бы поставить ещё столик?'),
    } : undefined,
  ];
  const start = (offset / 3) % choices.length;
  for (let i = 0; i < choices.length; i++) {
    const note = choices[(start + i) % choices.length];
    if (note) return note;
  }
}
