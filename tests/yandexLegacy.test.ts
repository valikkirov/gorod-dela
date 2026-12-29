import { expect, it } from 'vitest';
import { closedCity } from '../src/game/yandexLegacy';
import { City } from '../src/sim/city';
import { Simulation } from '../src/sim/simulation';

const raw = JSON.stringify(new City(new Simulation(5)).serialize());
const head = {raw:'original', date:'123', revision:'R1'};
for (const draft of [true,false,undefined]) {
  it('012 accepts a validated closed proposal, draft='+draft, () => {
    expect(closedCity(JSON.stringify({raw,base:head,draft}),head)).toBe(raw);
  });
}
for (const field of ['raw','revision','date']) {
  it('012 rejects stale '+field, () => {
    expect(closedCity(JSON.stringify({raw,base:{...head,[field]:'different'}}),head)).toBeUndefined();
  });
}
it('012 skips damaged proposals and equal snapshots', () => {
  for (const value of [null,'{','{}',JSON.stringify({raw:'{}',base:head}),
    JSON.stringify({raw,base:head,draft:'false'}),JSON.stringify({raw:head.raw,base:head})]) {
    expect(closedCity(value,head)).toBeUndefined();
  }
});
