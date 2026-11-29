import { describe, expect, it } from 'vitest';
import { City } from '../src/sim/city';
import { Simulation } from '../src/sim/simulation';

describe('Гирлянда дружбы', () => {
  it('фонарик за друга даёт уют во всех залах, не больше пяти, только растёт и сохраняется', () => {
    const c = new City(new Simulation(7));
    c.main.openCafe('cafe');
    const before = c.main.cafe.interior.cozy;
    expect(c.setFriends(2)).toBe(true);
    expect(c.main.cafe.interior.cozy).toBe(before + 2);
    // Меньшее число не отнимает фонарики, больше пяти не бывает
    expect(c.setFriends(1)).toBe(false);
    c.setFriends(9);
    expect(c.friends).toBe(5);
    const back = City.restore(JSON.parse(JSON.stringify(c.serialize())))!;
    expect(back.friends).toBe(5);
    expect(back.main.cafe.interior.friends).toBe(5);
    expect(back.main.cafe.interior.cozy).toBe(before + 5);
  });
});
