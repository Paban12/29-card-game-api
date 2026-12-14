'use strict';

const { E, seededRng, PLAYERS, skipDoubling } = require('./helpers');

const fresh = (profile, seed = 3, dealer = 0) =>
  E.createGame({ players: PLAYERS, profile, dealerSeat: dealer, rng: seededRng(seed) });

function bidThrough(s, steps, rng) {
  let st = s;
  steps.forEach(([seat, amt]) => {
    st = amt === 'pass' ? E.passBid(st, seat).state : E.placeBid(st, seat, amt).state;
  });
  return st;
}

describe('bidding', () => {
  test('validates bids: turn, range, higher than current', () => {
    const s = fresh();
    expect(s.bidding.turnSeat).toBe(1);
    expect(E.validateBid(s, 0, 16).code).toBe('NOT_YOUR_TURN');
    expect(E.validateBid(s, 1, 15).code).toBe('BID_TOO_LOW');
    expect(E.validateBid(s, 1, 29).code).toBe('BID_TOO_HIGH');
    expect(E.validateBid(s, 1, 16.5).valid).toBe(false);
    expect(E.validateBid(s, 1, 16).valid).toBe(true);
    const s2 = E.placeBid(s, 1, 17).state;
    expect(E.validateBid(s2, 2, 17).code).toBe('BID_NOT_HIGHER');
    expect(E.validateBid(s2, 2, 18).valid).toBe(true);
    expect(() => E.placeBid(s2, 2, 16)).toThrow(E.GameError);
  });

  test('pure functions do not mutate input state', () => {
    const s = fresh();
    const snap = JSON.stringify(s);
    E.placeBid(s, 1, 16);
    E.passBid(s, 1);
    expect(JSON.stringify(s)).toBe(snap);
  });

  test('auction ends when three players pass after a bid; highest bidder is declarer', () => {
    let s = fresh();
    s = bidThrough(s, [[1, 16], [2, 17], [3, 'pass'], [0, 'pass']]);
    expect(s.phase).toBe('BIDDING');
    // seat 1 may still raise or pass
    expect(s.bidding.turnSeat).toBe(1);
    s = E.passBid(s, 1).state;
    expect(s.phase).toBe('BIDDING_COMPLETED');
    const r = E.completeAuction(s);
    expect(r.state.phase).toBe('TRUMP_SELECTION');
    expect(r.state.declarerSeat).toBe(2);
    expect(r.state.contract).toMatchObject({ amount: 17, teamId: 'A', declarerSeat: 2, multiplier: 1 });
    expect(r.state.turnSeat).toBe(2);
  });

  test('max bid ends the auction immediately', () => {
    let s = fresh();
    s = E.placeBid(s, 1, 28).state;
    expect(s.phase).toBe('BIDDING_COMPLETED');
    expect(E.completeAuction(s).state.declarerSeat).toBe(1);
  });

  test('passed players cannot bid again (turn skips them)', () => {
    let s = fresh();
    s = bidThrough(s, [[1, 'pass'], [2, 16], [3, 17], [0, 18]]);
    expect(s.bidding.turnSeat).toBe(2);
    s = E.placeBid(s, 2, 19).state;
    expect(s.bidding.turnSeat).toBe(3);
  });

  test('all pass triggers a redeal with the next dealer', () => {
    let s = fresh(undefined, 3, 0);
    s = bidThrough(s, [[1, 'pass'], [2, 'pass'], [3, 'pass'], [0, 'pass']]);
    expect(s.phase).toBe('BIDDING_COMPLETED');
    const r = E.completeAuction(s, seededRng(9));
    expect(r.state.phase).toBe('BIDDING');
    expect(r.state.dealerSeat).toBe(1);
    expect(r.state.redealCount).toBe(1);
    expect(r.state.bidding.turnSeat).toBe(2);
    expect(r.state.hands.every((h) => h.length === 4)).toBe(true);
    expect(r.events.some((e) => e.type === 'redeal')).toBe(true);
  });

  test('forceLastBidder policy forbids the last player from passing', () => {
    let s = fresh({ allPassPolicy: 'forceLastBidder' });
    s = bidThrough(s, [[1, 'pass'], [2, 'pass'], [3, 'pass']]);
    expect(E.validateBid(s, 0, 16).valid).toBe(true);
    expect(() => E.passBid(s, 0)).toThrow(/must bid/i);
    s = E.placeBid(s, 0, 16).state;
    expect(s.phase).toBe('BIDDING_COMPLETED');
    expect(E.completeAuction(s).state.declarerSeat).toBe(0);
  });

  test('custom min/max bid and opening bidder', () => {
    const s = fresh({ minBid: 18, maxBid: 24, openingBidder: 'dealer' }, 3, 2);
    expect(s.bidding.turnSeat).toBe(2);
    expect(E.validateBid(s, 2, 17).code).toBe('BID_TOO_LOW');
    expect(E.validateBid(s, 2, 25).code).toBe('BID_TOO_HIGH');
    expect(E.validateBid(s, 2, 18).valid).toBe(true);
  });
});

describe('trump selection', () => {
  function atTrump(profile) {
    let s = fresh(profile);
    s = E.placeBid(s, 1, 16).state;
    s = bidThrough(s, [[2, 'pass'], [3, 'pass'], [0, 'pass']]);
    return E.completeAuction(s).state;
  }

  test('only declarer may select a valid suit', () => {
    const s = atTrump();
    expect(E.validateTrumpSelection(s, 0, 'H').code).toBe('NOT_DECLARER');
    expect(E.validateTrumpSelection(s, 1, 'X').code).toBe('INVALID_SUIT');
    expect(() => E.selectTrump(s, 2, 'H')).toThrow(E.GameError);
    expect(() => E.selectTrump(s, 1, 'Z')).toThrow(E.GameError);
  });

  test('selecting trump deals remaining 4 cards and starts play', () => {
    const s = atTrump();
    const dbl = E.selectTrump(s, 1, 'S');
    expect(dbl.state.phase).toBe('DOUBLING');
    const r = { state: skipDoubling(dbl.state) };
    expect(r.state.phase).toBe('GAME_PLAYING');
    expect(r.state.hands.every((h) => h.length === 8)).toBe(true);
    expect(new Set(r.state.hands.flat()).size).toBe(32);
    expect(r.state.trump).toMatchObject({ suit: 'S', revealed: false, declarerSeat: 1 });
    expect(r.state.turnSeat).toBe(1); // left of dealer 0
    expect(() => E.selectTrump(r.state, 1, 'S')).toThrow(E.GameError);
  });

  test('open mode reveals trump immediately', () => {
    const r = E.selectTrump(atTrump({ trumpMode: 'open' }), 1, 'D');
    expect(r.state.trump.revealed).toBe(true);
    expect(r.events.find((e) => e.type === 'trumpSelected').suit).toBe('D');
  });

  test('hidden mode events do not expose the suit publicly', () => {
    const r = E.selectTrump(atTrump(), 1, 'D');
    const pub = r.events.find((e) => e.type === 'trumpSelected');
    expect(pub.suit).toBeUndefined();
    const priv = r.events.find((e) => e.type === 'trumpSuitPrivate');
    expect(priv).toMatchObject({ suit: 'D', visibleTo: 1 });
  });

  test('declarer plays first when firstLeader is declarer', () => {
    const r = { state: skipDoubling(E.selectTrump(atTrump({ firstLeader: 'declarer' }), 1, 'H').state) };
    expect(r.state.turnSeat).toBe(1);
  });
});
