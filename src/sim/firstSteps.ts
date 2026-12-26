import { L } from './i18n';
// «Первые шаги»: короткие задачи на первые минуты игры — чтобы новичок сразу видел прогресс.
// Наград деньгами нет: только галочка и похвала, баланс не меняется.

export type StepId = 'guests' | 'price' | 'stock' | 'revenue' | 'resident';

export interface FirstStep {
  id: StepId;
  title: string;
  hint: string;
}

export const FIRST_STEPS: FirstStep[] = [
  { id: 'guests', get title() { return L('Обслужи 10 гостей'); }, get hint() { return L('Открой кафе и дождись первых посетителей'); } },
  { id: 'price', get title() { return L('Поменяй цену'); }, get hint() { return L('Меню → «Меню и\u00a0цены»: нажми на позицию и поставь свою цену'); } },
  { id: 'stock', get title() { return L('Закажи продукты'); }, get hint() { return L('Меню → «Склад»: закажи впрок или поменяй, сколько держать'); } },
  { id: 'revenue', get title() { return L('Выручка за день от 3 000 ₽'); }, get hint() { return L('Считается в конце дня'); } },
  { id: 'resident', get title() { return L('Узнай, чего хотят жители'); }, get hint() { return L('Нажми на любого жителя на карте: куда идёт, что любит, знает ли о тебе'); } },
];

/** Сколько гостей нужно для первого шага */
export const STEP_GUESTS = 10;
export const STEP_REVENUE = 3000;
