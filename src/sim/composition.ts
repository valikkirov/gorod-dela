// Состав позиций меню (GDD §13.4, блок 3). Пока только описание: стаканчик, вода и сахар
// в поставках и себестоимости не участвуют — учёт продумаем позже.
import { parseDish, type BaseId } from './dishes';

import { L } from './i18n';
const COMPOSITION: Record<string, string[]> = {
  get americano() { return [L('вода'), L('молотый кофе из зёрен'), L('сахар по желанию'), L('стаканчик')]; },
  get cappuccino() { return [L('эспрессо'), L('молоко'), L('молочная пена'), L('сахар по желанию'), L('стаканчик')]; },
  get latte() { return [L('эспрессо'), L('много молока'), L('немного пены'), L('сахар по желанию'), L('стаканчик')]; },
  get raf() { return [L('эспрессо'), L('сливки'), L('ванильный сахар'), L('стаканчик')]; },
  get croissant() { return [L('слоёное тесто'), L('сливочное масло')]; },
  get sandwich() { return [L('хлеб'), L('начинка с кухни'), L('зелень'), L('упаковка')]; },
  get syrniki() { return [L('творог'), L('яйцо'), L('мука'), L('сметана к подаче')]; },
  get soup() { return [L('бульон'), L('овощи'), L('хлеб к супу')]; },
  get lunch() { return [L('суп'), L('горячее'), L('салат'), L('морс')]; },
  get tea() { return [L('чай'), L('кипяток'), L('кусок пирога')]; },
  get lemonade() { return [L('вода'), L('лимон'), L('сахарный сироп'), L('лёд')]; },
  get beer() { return [L('пиво из бочки'), L('бокал')]; },
  get cider() { return [L('яблочный сидр'), L('бокал')]; },
  get cocoa() { return [L('какао'), L('горячее молоко'), L('маршмеллоу'), L('стаканчик')]; },
  get mulled() { return [L('виноградный сок'), L('ягоды'), L('корица и\u00a0гвоздика'), L('стаканчик')]; },
  get gingerbread() { return [L('имбирное тесто'), L('мёд'), L('глазурь')]; },
  get 'iced-latte'() { return [L('эспрессо'), L('холодное молоко'), L('сироп'), L('лёд'), L('стаканчик')]; },
  get icecream() { return [L('сливочное мороженое'), L('ягоды'), L('сироп')]; },
  get okroshka() { return [L('овощи и\u00a0зелень'), L('отварное мясо'), L('кефир или квас')]; },
  // Пекарня — своя выпечка с утра
  get bread() { return [L('мука'), L('закваска'), L('вода'), L('соль')]; },
  get bun() { return [L('сдобное тесто'), L('корица'), L('сахарная глазурь')]; },
  get pie() { return [L('дрожжевое тесто'), L('тушёная капуста')]; },
};

/** Основа своего блюда — как похожая позиция каталога */
const BASE_COMPOSITION: Record<BaseId, string[]> = {
  get 'milk-coffee'() { return [L('эспрессо'), L('молоко'), L('стаканчик')]; },
  get 'black-coffee'() { return [L('вода'), L('молотый кофе из зёрен'), L('стаканчик')]; },
  get pastry() { return [L('булочка из сдобного теста')]; },
  get toast() { return [L('поджаренный хлеб'), L('начинка с кухни')]; },
  get soup() { return [L('бульон'), L('овощи')]; },
  get hot() { return [L('горячее блюдо с кухни'), L('гарнир')]; },
  get tea() { return [L('чай'), L('кипяток')]; },
  get lemonade() { return [L('вода'), L('лимон'), L('лёд')]; },
};

/** Из чего сделана позиция — для подписи в меню. Пустой список — состава нет. */
export function compositionOf(itemId: string): string[] {
  const dish = parseDish(itemId);
  if (dish) return [...BASE_COMPOSITION[dish.base.id], ...dish.addIns.map((a) => a.name.toLowerCase())];
  return COMPOSITION[itemId] ?? [];
}
