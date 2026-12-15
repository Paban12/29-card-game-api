'use strict';

const { E, seededRng, PLAYERS, skipDoubling, playRobotMatch } = require('./helpers');
const pairMod = require('../../src/game-engine/pair');

const teamOf = (seat) => (seat % 2 === 0 ? 'A' : 'B');
const clone = (x) => JSON.parse(JSON.stringify(x));

// Round state at GAME_PLAYING: the opening seat bids `bid` (the others pass) and picks trump `suit`.
function toPlay({ bid = 20, suit = 'H', profile = {}, seed = 3, revealed = true } = {}) {
  const rng = seededRng(seed);
  let s = E.createGame({ players: PLAYERS, profile: { enableDouble: false, ...profile }, dealerSeat: 0, rng });
  const declarer = s.turnSeat;
  s = E.placeBid(s, declarer, bid).state;
  while (s.phase === 'BIDDING') s = E.passBid(s, s.bidding.turnSeat).state;
  s = E.completeAuction(s, rng).state;
  s = E.selectTrump(s, declarer, suit, rng).state;
  s = skipDoubling(s);
  expect(s.phase).toBe('GAME_PLAYING');
  s = clone(s);
  s.trump.revealed = revealed;
  return { s, declarer, rng };
}
// Give `seat` the K and Q of `suit` in its dealt hand (test fixture; the engine checks dealtHands).
function giveKQ(s, seat, suit) {
  const st = clone(s);
  st.dealtHands = st.dealtHands.map((h) => h.filter((c) => c !== 'K' + suit && c !== 'Q' + suit));
  st.dealtHands[seat] = st.dealtHands[seat].slice(0, 6).concat(['K' + suit, 'Q' + suit]);
  return st;
}
const partnerOf = (seat) => (seat + 2) % 4;
const opponentOf = (seat) => (seat + 1) % 4;

describe('trump pair: detection and rejection', () => {
  test('1 my team pair: partner declares, owner = bidding team, event + view carry the info', () => {
    const { s, declarer } = toPlay({ bid: 20 });
    const st = giveKQ(s, partnerOf(declarer), 'H');
    const seat = partnerOf(declarer);
    expect(E.getPlayerGameState(st, seat).canDeclarePair).toBe(true);
    expect(E.getPlayerGameState(st, declarer).canDeclarePair).toBe(false);
    const r = E.declarePair(st, seat);
    expect(r.events).toHaveLength(1);
    expect(r.events[0]).toMatchObject({ type: 'pairDeclared', hasTrumpPair: true, pairOwnerTeam: teamOf(declarer), trumpSuit: 'H', originalBid: 20, pairAdjustment: -4, adjustedBid: 16, declaredBySeat: seat, visibleTo: 'all' });
    const v = E.getPlayerGameState(r.state, declarer);
    expect(v.pair).toMatchObject({ hasTrumpPair: true, adjustedBid: 16, originalBid: 20 });
    expect(v.contract).toMatchObject({ amount: 20, originalBid: 20, pairAdjustment: -4, adjustedBid: 16 });
    expect(E.getPlayerGameState(r.state, seat).canDeclarePair).toBe(false);
  });

  test('2 opponent pair: +4 on the bid', () => {
    const { s, declarer } = toPlay({ bid: 20 });
    const opp = opponentOf(declarer);
    const r = E.declarePair(giveKQ(s, opp, 'H'), opp);
    expect(r.events[0]).toMatchObject({ pairOwnerTeam: teamOf(opp), originalBid: 20, pairAdjustment: 4, adjustedBid: 24 });
    expect(r.state.contract.amount).toBe(20);
  });

  test('3 K+Q of a non-trump suit is no pair and is rejected', () => {
    const { s, declarer } = toPlay({ bid: 20, suit: 'H' });
    const st = giveKQ(s, declarer, 'S');
    expect(E.getPlayerGameState(st, declarer).canDeclarePair).toBe(false);
    expect(() => E.declarePair(st, declarer)).toThrow(/King and Queen of trump/);
    // only K of trump (no Q)
    const st2 = clone(s);
    st2.dealtHands = st2.dealtHands.map((h) => h.filter((c) => c !== 'QH'));
    st2.dealtHands[declarer][0] = 'KH';
    expect(() => E.declarePair(st2, declarer)).toThrow(/King and Queen of trump/);
  });

  test('pair counts from the DEALT hand even when one card was already played', () => {
    const { s, declarer } = toPlay({ bid: 20 });
    const st = giveKQ(s, declarer, 'H');
    st.hands[declarer] = st.hands[declarer].filter((c) => c !== 'KH');
    expect(E.canDeclarePair(st, declarer)).toBe(true);
  });

  test('7 duplicate declaration rejected; adjustment applied once', () => {
    const { s, declarer } = toPlay({ bid: 22 });
    const st = giveKQ(giveKQ(s, declarer, 'H'), declarer, 'H');
    const r = E.declarePair(st, declarer);
    expect(r.state.contract.adjustedBid).toBe(18);
    expect(() => E.declarePair(r.state, declarer)).toThrow(/already declared/);
    // even another holder (not possible with real cards, forced by fixture) cannot declare a second pair
    const other = giveKQ(r.state, opponentOf(declarer), 'H');
    expect(() => E.declarePair(other, opponentOf(declarer))).toThrow(/already declared/);
    expect(E.getPlayerGameState(r.state, declarer).canDeclarePair).toBe(false);
    expect(r.state.contract.adjustedBid).toBe(18);
  });

  test('8 declaring before trump is selected (or outside card play) is rejected', () => {
    const rng = seededRng(5);
    let s = E.createGame({ players: PLAYERS, profile: { enableDouble: false }, dealerSeat: 0, rng });
    expect(() => E.declarePair(s, 0)).toThrow(/Trump has not been selected/);
    const declarer = s.turnSeat;
    s = E.placeBid(s, declarer, 16).state;
    while (s.phase === 'BIDDING') s = E.passBid(s, s.bidding.turnSeat).state;
    s = E.completeAuction(s, rng).state;
    expect(s.phase).toBe('TRUMP_SELECTION');
    expect(() => E.declarePair(s, declarer)).toThrow(/Trump has not been selected/);
    for (let seat = 0; seat < 4; seat++) expect(E.getPlayerGameState(s, seat).canDeclarePair).toBe(false);
    // trump chosen but doubling still open
    const d = E.selectTrump(s, declarer, 'H', rng).state;
    const dbl = E.resolveProfile({ enableDouble: true });
    if (dbl.enableDouble && d.phase === 'DOUBLING') expect(() => E.declarePair(d, declarer)).toThrow(/while cards are being played/);
  });

  test('hidden trump: only the declarer may declare before reveal and the broadcast has no suit', () => {
    const { s, declarer } = toPlay({ bid: 18, revealed: false });
    const partner = partnerOf(declarer);
    const st = giveKQ(giveKQ(s, partner, 'H'), declarer, 'H');
    // partner holds K+Q of the (hidden) trump: same answer as "no pair", nothing leaks
    const stP = giveKQ(s, partner, 'H');
    expect(E.getPlayerGameState(stP, partner).canDeclarePair).toBe(false);
    expect(() => E.declarePair(stP, partner)).toThrow(/King and Queen of trump/);
    const r = E.declarePair(giveKQ(s, declarer, 'H'), declarer);
    expect(r.events[0].trumpSuit).toBeNull();
    expect(r.events[0]).toMatchObject({ pairOwnerTeam: teamOf(declarer), adjustedBid: 16, pairAdjustment: -2 });
    expect(E.getPlayerGameState(r.state, declarer).pair.trumpSuit).toBe('H');
    expect(E.getPlayerGameState(r.state, opponentOf(declarer)).pair.trumpSuit).toBeNull();
    expect(E.getPublicGameState(r.state).pair.trumpSuit).toBeNull();
    // once trump is revealed everyone sees the suit and the partner may declare
    const rev = clone(stP);
    rev.trump.revealed = true;
    expect(E.getPlayerGameState(rev, partner).canDeclarePair).toBe(true);
    void st;
  });
});

describe('trump pair: bid adjustment table', () => {
  test('own team: 16,18,20,22,24 -> 16,16,16,18,20', () => {
    const exp = { 16: 16, 18: 16, 20: 16, 22: 18, 24: 20 };
    for (const [bid, adj] of Object.entries(exp)) {
      const { s, declarer } = toPlay({ bid: Number(bid) });
      const r = E.declarePair(giveKQ(s, declarer, 'H'), declarer);
      expect(r.state.contract).toMatchObject({ amount: Number(bid), originalBid: Number(bid), adjustedBid: adj, pairAdjustment: adj - Number(bid) });
    }
    // 4 and 5: bid 16 and 18 with own pair
    expect(pairMod.computeAdjustment(16, 'A', 'A')).toEqual({ originalBid: 16, adjustedBid: 16, pairAdjustment: 0 });
    expect(pairMod.computeAdjustment(18, 'A', 'A')).toEqual({ originalBid: 18, adjustedBid: 16, pairAdjustment: -2 });
  });
  test('opponent pair: 16,18,20,24 -> 20,22,24,28 and 28 -> 32 (lost)', () => {
    const exp = { 16: 20, 18: 22, 20: 24, 24: 28, 28: 32 };
    for (const [bid, adj] of Object.entries(exp)) {
      const { s, declarer } = toPlay({ bid: Number(bid) });
      const opp = opponentOf(declarer);
      const r = E.declarePair(giveKQ(s, opp, 'H'), opp);
      expect(r.state.contract).toMatchObject({ originalBid: Number(bid), adjustedBid: adj, pairAdjustment: 4 });
    }
    expect(pairMod.computeAdjustment(24, 'A', 'B').adjustedBid).toBe(28);
  });
  test('opponent pair on 28: adjusted 32 is unreachable, declarer team loses even with every point', () => {
    const { s, declarer } = toPlay({ bid: 28 });
    const opp = opponentOf(declarer);
    let st = E.declarePair(giveKQ(s, opp, 'H'), opp).state;
    st = clone(st);
    st.scores[teamOf(declarer)].points = 29;
    st.phase = 'ROUND_SCORING';
    const res = E.completeGame(st).state.result;
    expect(res).toMatchObject({ made: false, adjustedBid: 32, originalBid: 28, pairAdjustment: 4 });
    expect(res.gamePointsDelta[teamOf(declarer)]).toBeLessThan(0);
  });
});

describe('trump pair: scoring', () => {
  const finish = (st, declarerTeam, points) => {
    const x = clone(st);
    x.scores[declarerTeam].points = points;
    x.scores[declarerTeam === 'A' ? 'B' : 'A'].points = 29 - points;
    x.phase = 'ROUND_SCORING';
    return E.completeGame(x).state.result;
  };
  test('no pair: standard result unchanged and original == adjusted', () => {
    const { s, declarer } = toPlay({ bid: 20 });
    const t = teamOf(declarer);
    expect(finish(s, t, 20)).toMatchObject({ made: true, hasTrumpPair: false, originalBid: 20, adjustedBid: 20, pairAdjustment: 0, pairOwnerTeam: null });
    expect(finish(s, t, 19).made).toBe(false);
  });
  test('own pair lowers the target (20 -> 16), opponent pair raises it (20 -> 24)', () => {
    const { s, declarer } = toPlay({ bid: 20 });
    const t = teamOf(declarer);
    const own = E.declarePair(giveKQ(s, declarer, 'H'), declarer).state;
    expect(finish(own, t, 16)).toMatchObject({ made: true, hasTrumpPair: true, pairOwnerTeam: t, trumpSuit: 'H', originalBid: 20, adjustedBid: 16, pairAdjustment: -4 });
    expect(finish(own, t, 15).made).toBe(false);
    const opp = opponentOf(declarer);
    const against = E.declarePair(giveKQ(s, opp, 'H'), opp).state;
    expect(finish(against, t, 23).made).toBe(false);
    expect(finish(against, t, 24)).toMatchObject({ made: true, adjustedBid: 24, pairOwnerTeam: teamOf(opp) });
  });
  test('double/redouble multiplier still applies to the declarer team only', () => {
    const { s, declarer } = toPlay({ bid: 20 });
    const t = teamOf(declarer);
    let st = E.declarePair(giveKQ(s, declarer, 'H'), declarer).state;
    st = clone(st);
    st.contract.multiplier = 4;
    const res = finish(st, t, 16);
    expect(res.gamePointsDelta[t]).toBe(res.multiplier * E.DEFAULT_RULE_PROFILE.gamePointsOnSuccess);
    expect(res.gamePointsDelta[t === 'A' ? 'B' : 'A']).toBe(0);
  });
  test('9 six rounds: pair info is stored per round, resets every round and the match score follows', () => {
    const rng = seededRng(11);
    let m = E.createMatch({ players: PLAYERS, profile: { matchMode: 'rounds', enableDouble: false } });
    const seenAdjusted = [];
    for (let round = 1; round <= 6; round++) {
      let s = E.startMatchRound(m, rng);
      expect(s.pair).toBeNull(); // reset at the start of every round
      const declarer = s.turnSeat;
      s = E.placeBid(s, declarer, 20).state;
      while (s.phase === 'BIDDING') s = E.passBid(s, s.bidding.turnSeat).state;
      s = E.completeAuction(s, rng).state;
      s = E.selectTrump(s, declarer, 'S', rng).state;
      expect(s.phase).toBe('GAME_PLAYING');
      s = clone(s);
      s.trump.revealed = true;
      expect(s.contract.adjustedBid).toBe(20);
      const pattern = round % 3; // 1: own pair, 2: opponent pair, 0: none
      if (pattern === 1) s = E.declarePair(giveKQ(s, declarer, 'S'), declarer).state;
      if (pattern === 2) { const o = opponentOf(declarer); s = E.declarePair(giveKQ(s, o, 'S'), o).state; }
      seenAdjusted.push(s.contract.adjustedBid);
      s.scores[teamOf(declarer)].points = 20; // declarer team scores exactly the original bid
      s.scores[teamOf(declarer) === 'A' ? 'B' : 'A'].points = 9;
      s.phase = 'ROUND_SCORING';
      const done = E.completeGame(s).state;
      const before = { ...m.scores };
      m = E.calculateMatchScore(m, done.result).state;
      const hist = m.history[m.history.length - 1].summary;
      expect(hist).toMatchObject({ originalBid: 20, adjustedBid: pattern === 1 ? 16 : pattern === 2 ? 24 : 20, hasTrumpPair: pattern !== 0 });
      // 20 points makes 16 and 20, fails 24
      expect(done.result.made).toBe(pattern !== 2);
      const delta = done.result.gamePointsDelta;
      expect(m.scores.A - before.A).toBe(delta.A);
      expect(m.scores.B - before.B).toBe(delta.B);
    }
    expect(seenAdjusted).toEqual([16, 24, 20, 16, 24, 20]);
    expect(E.roundResultsOf(m)).toHaveLength(6); // a tied score would add a tie-break round, so status is not asserted
    expect(E.roundResultsOf(m).map((r) => r.pairAdjustment)).toEqual([-4, 4, 0, -4, 4, 0]);
    const total = E.roundResultsOf(m).reduce((a, r) => ({ A: a.A + r.gamePointsDelta.A, B: a.B + r.gamePointsDelta.B }), { A: 0, B: 0 });
    expect({ A: m.scores.A, B: m.scores.B }).toEqual(total);
  });
});

describe('trump pair: variants and robots', () => {
  test('works in 7th card (hidden trump from the pick) and joker variants', () => {
    for (const profile of [{ seventhCardMode: true }, { jokerMode: true }]) {
      const { s, declarer } = toPlay({ bid: 18, profile });
      expect(s.dealtHands).toHaveLength(4);
      const r = E.declarePair(giveKQ(s, declarer, 'H'), declarer);
      expect(r.state.contract).toMatchObject({ originalBid: 18, adjustedBid: 16 });
    }
  });
  test('natural deal: a K+Q holder exists for some seeds and is detected from the dealt hand', () => {
    let found = 0;
    for (let seed = 1; seed < 80 && !found; seed++) {
      const { s } = toPlay({ bid: 16, suit: 'S', seed });
      for (let seat = 0; seat < 4; seat++) {
        const h = s.dealtHands[seat];
        const has = h.includes('KS') && h.includes('QS');
        expect(pairMod.holdsTrumpPair(s, seat)).toBe(has);
        if (has) found += 1;
      }
    }
    expect(found).toBeGreaterThan(0);
  });
  test('robot that holds the trump pair declares (decidePair), others do not', () => {
    const { s, declarer } = toPlay({ bid: 20 });
    const st = giveKQ(s, declarer, 'H');
    expect(E.decidePair(E.getPlayerGameState(st, declarer))).toEqual({ type: 'pair' });
    expect(E.decidePair(E.getPlayerGameState(st, opponentOf(declarer)))).toBeNull();
    const after = E.declarePair(st, declarer).state;
    expect(E.decidePair(E.getPlayerGameState(after, declarer))).toBeNull();
  });
  test('original bid is never mutated by the declaration or by the finished round', () => {
    const { s, declarer } = toPlay({ bid: 24 });
    const before = clone(s.contract);
    const r = E.declarePair(giveKQ(s, declarer, 'H'), declarer);
    expect(r.state.contract.amount).toBe(24);
    expect(r.state.contract.originalBid).toBe(24);
    expect(s.contract).toEqual(before); // input state untouched
    expect(r.state.pair.originalBid).toBe(24);
  });
  test('no hand data of other seats leaks through the views', () => {
    const { s, declarer } = toPlay({ bid: 20 });
    const st = E.declarePair(giveKQ(s, declarer, 'H'), declarer).state;
    expect(JSON.stringify(E.getPublicGameState(st))).not.toMatch(/dealtHands/);
    expect(JSON.stringify(E.getPlayerGameState(st, 1))).not.toMatch(/dealtHands/);
  });
  test('robot matches without pair play still complete (engine regression)', () => {
    const { match } = playRobotMatch(7, ['MEDIUM', 'MEDIUM', 'MEDIUM', 'MEDIUM'], { enableDouble: false });
    expect(match.status).toBe('COMPLETED');
    match.history.forEach((h) => expect(h.summary.adjustedBid).toBeDefined());
  });
});
