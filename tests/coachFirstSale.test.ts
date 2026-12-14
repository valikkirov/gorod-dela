import { describe, expect, it } from 'vitest';
import { escapeCoachHtml, firstDayResultText, firstSaleText } from '../src/game/coachFirstSale';

describe('обучение: первый реальный покупатель', () => {
  it('показывает конкретное имя, товар и фактическую оплату без выдуманной причины визита', () => {
    const message = firstSaleText({ residentName: 'Никита Кузнецов', itemName: 'Американо', price: 150 });
    expect(message).toContain('Никита Кузнецов');
    expect(message).toContain('Американо');
    expect(message).toContain('150');
    expect(message).not.toContain('по пути');
    expect(message).not.toContain('из-за цены');
  });

  it('экранирует данные персонажей и товаров из сохранения', () => {
    expect(escapeCoachHtml('<b>&"\'')).toBe('&lt;b&gt;&amp;&quot;&#39;');
    const message = firstSaleText({ residentName: '<img src=x>', itemName: 'Кофе & чай', price: 120 });
    expect(message).toContain('&lt;img src=x&gt;');
    expect(message).toContain('Кофе &amp; чай');
    expect(message).not.toContain('<img');
  });

  it('итог дня содержит количество покупателей, выручку и знак результата', () => {
    const pos = firstDayResultText(8, 3200, 400);
    const neg = firstDayResultText(5, 800, -250);
    expect(pos).toContain('8');
    expect(pos.replace(/\s/g, '')).toContain('3200');
    expect(pos).toContain('+');
    expect(neg).toContain('5');
    expect(neg).toContain('250');
    expect(neg).toContain('−'); // знак в форматировании денег — может отличаться? Проверить фактическую валютную строку.
  });
});
