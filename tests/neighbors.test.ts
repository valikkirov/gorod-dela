import { describe, it, expect, afterEach } from 'vitest';
import { neighborNote } from '../src/game/neighbors';
import { setLang } from '../src/sim/i18n';
import { EN } from '../src/i18n/en';

type Shift = Parameters<typeof neighborNote>[0][number];
const shift = (day: number, extra: Partial<Shift> = {}): Shift =>
  ({day, opened:true, profit:-100, writtenOff:0, missed:{}, newAware:{}, currency:'RUB', ...extra});
const read = (extra: Partial<Shift>) => neighborNote([shift(1),shift(2,extra)],3);
afterEach(() => setLang('ru'));

describe('Реплики после обучения', () => {
  it('молчит в первый день, при выходном, устаревшем и пустом отчёте', () => {
    expect(neighborNote([],1)).toBeUndefined();
    expect(neighborNote([shift(4,{writtenOff:20})],5)).toBeUndefined();
    expect(read({})).toBeUndefined();
    expect(read({dayOff:true,writtenOff:20})).toBeUndefined();
    expect(neighborNote([shift(1),shift(2,{writtenOff:20})],4)).toBeUndefined();
  });
  it('различает рекомендации и рекламу, очередь и отказ по другой причине', () => {
    expect(read({newAware:{social:5},missed:{queue:2}})).toBeUndefined();
    expect(read({newAware:{word:1}})?.id).toBe('zinaida');
    expect(read({missed:{queue:3}})?.id).toBe('lesha');
    expect(read({noSeat:1})?.id).toBe('architect');
    expect(read({writtenOff:210})?.line).toContain('210');
    expect(read({profit:85})?.line).toContain('85');
  });
  it('отсчитывает от открытия, сохраняет выбор при перезагрузке и чередует героев', () => {
    const reports = [shift(1,{opened:false}),shift(2)];
    const seen = [];
    for (let i=3;i<=12;i++) {
      reports.push(shift(i,{writtenOff:210,newAware:{word:3},missed:{queue:4},noSeat:1}));
      const note = neighborNote(reports,i+1);
      expect(neighborNote(JSON.parse(JSON.stringify(reports)),i+1)).toEqual(note);
      if(note) seen.push([i,note.id]);
    }
    expect(seen).toEqual([[3,'zinaida'],[6,'lesha'],[9,'marina'],[12,'architect']]);
  });
  it('переводит суммы и реплики', () => {
    setLang('en', EN);
    expect(read({writtenOff:250})?.line).toContain('$5.00');
    expect(read({profit:100})?.line).toContain('$2.00');
    expect(read({noSeat:1})?.line).toContain('table');
  });
});
