import { formatMoney } from '../sim/economy';
import { tr } from '../sim/i18n';

/** Первая покупка: только факты из реального события sale, без выдуманной мотивации. */
export interface FirstSaleFact {
  residentName: string;
  itemName: string;
  price: number;
}

/** Имя и название продукта приходят из симуляции/сохранения, в подсказке они вставляются как HTML. */
export function escapeCoachHtml(value: string): string {
  return value.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

export function firstSaleText(sale: FirstSaleFact): string {
  const who = escapeCoachHtml(sale.residentName);
  const item = escapeCoachHtml(sale.itemName);
  return tr`<b>Первый покупатель!</b> ${who} · ${item} · ${formatMoney(sale.price)}. Вот первый результат твоего решения.`;
}

export function firstDayResultText(guests: number, revenue: number, profit: number): string {
  const signedProfit = `${profit >= 0 ? '+' : ''}${formatMoney(profit)}`;
  return tr`<b>Итоги дня:</b> ${guests} гостей · выручка ${formatMoney(revenue)} · результат ${signedProfit}. Посмотри ниже, на что ушли деньги и почему другие жители не купили.`;
}
