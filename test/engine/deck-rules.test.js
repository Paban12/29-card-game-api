'use strict';

const { E, seededRng, PLAYERS } = require('./helpers');

describe('deck and card values', () => {
  test('deck has 32 unique cards', () => {
    const d = E.createDeck();
    expect(d).toHaveLength(32);
    expect(new Set(d).size).toBe(32);
    d.forEach((c) => expect(() => E.parseCard(c)).not.toThrow());
  });

  test('shuffle preserves all cards and does not mutate input', () => {
    const d = E.createDeck();
    const copy = d.slice();
    const sh = E.shuffleDeck(d, seededRng(7));
    expect(d).toEqual(copy);
    expect(sh).toHaveLength(32);
    expect([...sh].sort()).toEqual([...d].sort());
    expect(sh).not.toEqual(d);
  });

  test('shuffle works with the default crypto rng', () => {
    const sh = E.shuffleDeck(E.createDeck());
    expect(new Set(sh).size).toBe(32);
  });

  test('card rank order is J > 9 > A > 10 > K > Q > 8 > 7', () => {
    const order = ['JH', '9H', 'AH', '10H', 'KH', 'QH', '8H', '7H'];
    for (let i = 0; i < order.length - 1; i++) {
      expect(E.calculateCardRank(order[i])).toBeGreaterThan(E.calculateCardRank(order[i + 1]));
    }
  });

  test('card points: J3 9=2 A1 10=1, rest 0; total 28', () => {
    expect(E.calculateCardPoints('JS')).toBe(3);
    expect(E.calculateCardPoints('9D')).toBe(2);
    expect(E.calculateCardPoints('AC')).toBe(1);
    expect(E.calculateCardPoints('10H')).toBe(1);
    ['KH', 'QH', '8H', '7H'].forEach((c) => expect(E.calculateCardPoints(c)).toBe(0));
    const total = E.createDeck().reduce((a, c) => a + E.calculateCardPoints(c), 0);
    expect(total).toBe(28);
    expect(total + E.DEFAULT_RULE_PROFILE.lastTrickBonus).toBe(29);
  });

  test('invalid cards are rejected', () => {
    ['', 'XH', '1H', '10X', null, 'JHH'].forEach((c) => expect(() => E.parseCard(c)).toThrow());
  });

  test('profile is configurable and validated', () => {
    const p = E.resolveProfile({ minBid: 17, cardPoints: { K: 1 }, trumpMode: 'open' });
    expect(p.minBid).toBe(17);
    expect(p.cardPoints.K).toBe(1);
    expect(p.cardPoints.J).toBe(3);
    expect(E.calculateCardPoints('KH', p)).toBe(1);
    expect(() => E.resolveProfile({ minBid: 30 })).toThrow(E.GameError);
    expect(() => E.resolveProfile({ trumpMode: 'x' })).toThrow(E.GameError);
    expect(() => E.resolveProfile({ rankOrder: ['J'] })).toThrow(E.GameError);
    const custom = E.resolveProfile({ rankOrder: ['A', 'J', '9', '10', 'K', 'Q', '8', '7'] });
    expect(E.calculateCardRank('AH', custom)).toBeGreaterThan(E.calculateCardRank('JH', custom));
  });

  test('createGame deals 4 cards to each seat and starts bidding left of dealer', () => {
    const s = E.createGame({ players: PLAYERS, dealerSeat: 2, rng: seededRng(1) });
    expect(s.phase).toBe('BIDDING');
    expect(s.hands.every((h) => h.length === 4)).toBe(true);
    expect(s.stock).toHaveLength(16);
    expect(s.bidding.turnSeat).toBe(3);
    const all = [...s.hands.flat(), ...s.stock];
    expect(new Set(all).size).toBe(32);
  });

  test('createGame rejects bad player lists', () => {
    expect(() => E.createGame({ players: PLAYERS.slice(0, 3) })).toThrow(E.GameError);
    expect(() => E.createGame({ players: PLAYERS, dealerSeat: 5 })).toThrow(E.GameError);
  });
});
