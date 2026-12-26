import { expect, it } from 'vitest';
import { replaceAfterConsent, restoreYandex } from '../src/game/saveRecovery';
import { City } from '../src/sim/city';
import { Simulation } from '../src/sim/simulation';

for (const mode of ['quota','drop','mismatch','changed','ok']) {
  it('verified recovery backup: '+mode, () => {
    const data = new Map([['slot',''],['slot:ya-damaged:1','older']]);
    const store = {
      getItem: (key:string) => data.get(key) ?? null,
      setItem(key:string, value:string) {
        if (mode === 'quota') throw Error('full');
        if (mode === 'drop') return;
        if (mode === 'changed') data.set('slot','other');
        data.set(key,mode === 'mismatch' ? 'wrong' : value);
      },
    };
    expect(replaceAfterConsent(store,'slot','','new')).toBe(mode === 'ok');
    expect(data.get('slot')).toBe(mode === 'ok' ? 'new' : mode === 'changed' ? 'other' : '');
    expect(data.get('slot:ya-damaged:1')).toBe('older');
    if (mode === 'ok') expect(data.get('slot:ya-damaged:2')).toBe('');
  });
}
it('accepts a legacy save but rejects missing cash or a damaged secondary venue', () => {
  const city = new City(new Simulation(42));
  city.openDistrict();
  const data = city.serialize();
  expect(restoreYandex(JSON.stringify(data.main))).toBeTruthy();
  expect(restoreYandex(JSON.stringify(data))).toBeTruthy();
  expect(restoreYandex(JSON.stringify({...data,branch:{version:-1}}))).toBeNull();
  expect(restoreYandex(JSON.stringify({...data.main,cash:null}))).toBeNull();
});
