'use strict';

const { E, seededRng, PLAYERS, playRobotMatch, skipDoubling } = require('./helpers');

// Legacy fixed-rounds mode (matchMode 'rounds'); room games use first-to-+winTarget, see win-target.test.js
const LEGACY = { matchMode: 'rounds' };
const DIFFS = ['EASY', 'MEDIUM', 'HARD', 'EXPERT'];

// Declarer = seat 1 (team B, partner seat 3); opponents = seats 0 and 2 (team A).
function atDoubling(profile, players = PLAYERS, seed = 11) {
  let s = E.createGame({ players, profile, dealerSeat: 0, rng: seededRng(seed) });
  s = E.placeBid(s, 1, 16).state;
  s = E.passBid(s, 2).state;
  s = E.passBid(s, 3).state;
  s = E.passBid(s, 0).state;
  s = E.completeAuction(s).state;
  return E.selectTrump(s, 1, 'S').state;
}

describe('default rule profile (first to +6, safety cap 50)', () => {
  test('defaults', () => {
    const p = E.DEFAULT_RULE_PROFILE;
    expect(p).toMatchObject({
      minBid: 16, maxBid: 28, matchRounds: 6, matchMode: 'multi', targetScore: 6, maxRounds: 50, tieBreak: 'EXTRA_ROUND', enableDouble: true, playDirection: 'ANTICLOCKWISE',
      rankOrder: ['J', '9', 'A', '10', 'K', 'Q', '8', '7'], lastTrickBonus: 1,
    });
    expect(Object.values(p.cardPoints).reduce((a, v) => a + v, 0) * 4).toBe(28);
  });
  test('profile validation rejects bad round settings', () => {
    expect(() => E.resolveProfile({ matchRounds: 0 })).toThrow(E.GameError);
    expect(() => E.resolveProfile({ tieBreak: 'COIN' })).toThrow(E.GameError);
    expect(() => E.resolveProfile({ doubleTimeoutSeconds: -1 })).toThrow(E.GameError);
  });
});

describe('double / redouble legality', () => {
  test('trump selection opens the DOUBLING phase before the first card', () => {
    const s = atDoubling();
    expect(s.phase).toBe('DOUBLING');
    expect(E.ALLOWED_TRANSITIONS.SECOND_CARD_DISTRIBUTION).toContain('DOUBLING');
    expect(E.ALLOWED_TRANSITIONS.DOUBLING).toEqual(['GAME_PLAYING']);
    expect(s.hands.every((h) => h.length === 8)).toBe(true);
    expect(s.currentTrick).toBeNull();
    const v = E.getPlayerGameState(s, 0);
    expect(v.doubling).toMatchObject({ state: 'OPEN', whoCanAct: 'OPPONENTS', canDouble: true, canRedouble: false, canDecline: true });
    expect(E.getPlayerGameState(s, 1).doubling).toMatchObject({ canDouble: false, canDecline: false });
    expect(E.getPlayerGameState(s, 3).doubling).toMatchObject({ canDouble: false, canDecline: false });
    expect(v.multiplier).toBe(1);
  });

  test('no cards can be played while doubling is open', () => {
    const s = atDoubling();
    expect(() => E.playCard(s, s.turnSeat, s.hands[s.turnSeat][0])).toThrow(E.GameError);
    expect(E.getPlayerGameState(s, 2).legalCards).toEqual([]);
  });

  test('only opponents double; either opponent seat may; declarer team may not', () => {
    const s = atDoubling();
    expect(() => E.double(s, 1)).toThrow(/Only the opponents/);
    expect(() => E.double(s, 3)).toThrow(E.GameError);
    expect(() => E.redouble(s, 3)).toThrow(E.GameError);
    expect(() => E.declineDouble(s, 3)).toThrow(E.GameError);
    [0, 2].forEach((seat) => {
      const r = E.double(s, seat);
      expect(r.state.doubling).toMatchObject({ state: 'DOUBLED', multiplier: 2, doubledBy: seat });
      expect(r.state.contract.multiplier).toBe(2);
      expect(r.events[0]).toMatchObject({ type: 'doubleUpdated', round: 1, multiplier: 2, state: 'DOUBLED', by: seat });
    });
  });

  test('after a double only the declarer team may redouble; double is once per round', () => {
    let s = E.double(atDoubling(), 0).state;
    expect(s.phase).toBe('DOUBLING');
    expect(() => E.double(s, 2)).toThrow(/already doubled/i);
    expect(() => E.redouble(s, 0)).toThrow(E.GameError);
    expect(() => E.redouble(s, 2)).toThrow(E.GameError);
    expect(() => E.declineDouble(s, 0)).toThrow(E.GameError);
    expect(E.getPlayerGameState(s, 3).doubling).toMatchObject({ whoCanAct: 'DECLARER_TEAM', canRedouble: true, canDecline: true, canDouble: false });
    const r = E.redouble(s, 3);
    s = r.state;
    expect(s.phase).toBe('GAME_PLAYING');
    expect(s.doubling).toMatchObject({ state: 'LOCKED', multiplier: 4, redoubledBy: 3 });
    expect(s.contract.multiplier).toBe(4);
    expect(r.events.map((e) => e.state).filter(Boolean)).toEqual(['REDOUBLED', 'LOCKED']);
  });

  test('declining closes the stage and locks the multiplier', () => {
    const none = E.declineDouble(atDoubling(), 2);
    expect(none.state.phase).toBe('GAME_PLAYING');
    expect(none.state.doubling).toMatchObject({ state: 'LOCKED', multiplier: 1, outcome: 'NONE' });
    expect(none.events.filter((e) => e.type === 'doubleUpdated').map((e) => e.state)).toEqual(['DECLINED', 'LOCKED']);
    const doubled = E.declineDouble(E.double(atDoubling(), 0).state, 1);
    expect(doubled.state.phase).toBe('GAME_PLAYING');
    expect(doubled.state.doubling).toMatchObject({ state: 'LOCKED', multiplier: 2, outcome: 'DOUBLED' });
  });

  test('locked once play starts: double, redouble and decline are rejected', () => {
    const s = E.declineDouble(atDoubling(), 2).state;
    expect(() => E.double(s, 0)).toThrow(/not open/);
    expect(() => E.redouble(s, 1)).toThrow(E.GameError);
    expect(() => E.declineDouble(s, 0)).toThrow(E.GameError);
    const played = E.playCard(s, s.turnSeat, s.hands[s.turnSeat][0]).state;
    expect(() => E.double(played, 0)).toThrow(E.GameError);
    expect(played.contract.multiplier).toBe(1);
  });

  test('profile with enableDouble=false skips the phase', () => {
    const s = atDoubling({ enableDouble: false });
    expect(s.phase).toBe('GAME_PLAYING');
    expect(s.doubling.state).toBe('LOCKED');
  });

  test('turn pointer prefers a human seat and moves to the declarer team after a double', () => {
    const players = PLAYERS.map((p) => ({ ...p, isRobot: p.seat !== 0 }));
    let s = atDoubling(undefined, players);
    expect(s.turnSeat).toBe(0); // human opponent
    s = E.double(s, 0).state;
    expect(s.turnSeat).toBe(1); // first declarer-team seat (both robots)
  });

  test('doubling view leaks no other hands', () => {
    const s = atDoubling();
    for (let seat = 0; seat < 4; seat++) {
      const json = JSON.stringify(E.getPlayerGameState(s, seat));
      [0, 1, 2, 3].filter((o) => o !== seat).forEach((o) => s.hands[o].forEach((c) => expect(json).not.toContain('"' + c + '"')));
      if (seat !== 1) expect(E.getPlayerGameState(s, seat).trump).not.toHaveProperty('suit');
    }
    expect(JSON.stringify(E.getPublicGameState(s))).not.toContain('myCards');
  });

  test('robots: EASY almost never doubles, stronger robots decide on hand strength', () => {
    const count = { EASY: 0, EXPERT: 0, declined: 0 };
    for (let i = 0; i < 300; i++) {
      const s = atDoubling(undefined, undefined, i + 1);
      const view = E.getPlayerGameState(s, s.turnSeat);
      ['EASY', 'EXPERT'].forEach((d) => {
        const a = E.decideAction(view, d, s.profile);
        expect(['double', 'decline']).toContain(a.type);
        if (a.type === 'double') count[d] += 1;
        else if (d === 'EXPERT') count.declined += 1;
      });
    }
    expect(count.EXPERT).toBeGreaterThan(count.EASY);
    expect(count.declined).toBeGreaterThan(0);
  });

  test('robots redouble from the declarer team view and never act out of turn', () => {
    const s = E.double(atDoubling(), 0).state;
    const view = E.getPlayerGameState(s, s.turnSeat);
    expect(['redouble', 'decline']).toContain(E.decideAction(view, 'EXPERT', s.profile).type);
    expect(() => E.decideAction(E.getPlayerGameState(s, 0), 'EXPERT', s.profile)).toThrow(E.GameError);
  });
});

describe('multiplier scoring', () => {
  function scored(multiplier, aPts, bPts, amount = 20, declarer = 1) {
    let s = E.declineDouble(atDoubling(), 2).state;
    s.phase = 'ROUND_SCORING';
    s.scores = { A: { points: aPts, tricks: 4 }, B: { points: bPts, tricks: 4 } };
    s.contract = { amount, teamId: declarer % 2 === 0 ? 'A' : 'B', declarerSeat: declarer, multiplier };
    return E.calculateContractResult(s);
  }
  test.each([1, 2, 4])('x%i success gives declarer team +%i, opponents 0', (m) => {
    const r = scored(m, 9, 20);
    expect(r).toMatchObject({ success: true, made: true, multiplier: m, declarerTeam: 'B', bid: 20 });
    expect(r.gamePointsDelta).toEqual({ A: 0, B: m });
  });
  test.each([1, 2, 4])('x%i failure gives declarer team -%i, opponents 0', (m) => {
    const r = scored(m, 15, 14);
    expect(r).toMatchObject({ success: false, multiplier: m });
    expect(r.gamePointsDelta).toEqual({ A: 0, B: -m });
  });
  test('6-round cumulative: only declarer team moves', () => {
    const rounds = [[1, 9, 20], [2, 9, 20], [4, 15, 14], [1, 15, 14], [2, 9, 20], [1, 15, 14]];
    const total = { A: 0, B: 0 };
    rounds.forEach(([m, a, b]) => { const d = scored(m, a, b).gamePointsDelta; total.A += d.A; total.B += d.B; });
    expect(total).toEqual({ A: 0, B: 2 + 1 - 4 - 1 + 2 - 1 });
  });
  test('success is points >= bid (equal counts)', () => {
    expect(scored(1, 9, 20, 20).success).toBe(true);
    expect(scored(1, 10, 19, 20).success).toBe(false);
  });
  test('roundCompleted event carries the contract outcome and cumulative score', () => {
    const s = E.declineDouble(atDoubling(), 2).state;
    s.phase = 'ROUND_SCORING';
    s.scores = { A: { points: 15, tricks: 4 }, B: { points: 14, tricks: 4 } };
    s.matchScore = { A: 3, B: -1, target: 6 };
    s.contract.multiplier = 2;
    const ev = E.completeGame(s).events.find((e) => e.type === 'roundCompleted');
    expect(ev).toMatchObject({
      round: 1, declarerTeam: 'B', bid: 16, teamPoints: { A: 15, B: 14 }, success: false, multiplier: 2,
      gamePointsDelta: { A: 0, B: -2 }, matchScore: { A: 3, B: -3 },
    });
  });
});

describe('six round match', () => {
  const result = (winner, delta, extra = {}) => ({
    winnerTeam: winner, declarerTeam: winner, made: true, multiplier: 1, contractAmount: 16, teamPoints: { A: 0, B: 0 }, gamePointsDelta: delta, ...extra,
  });
  const win = (t) => result(t, t === 'A' ? { A: 1, B: 0 } : { A: 0, B: 1 });

  test('dealer rotates R1 P1, R2 P2, R3 P3, R4 P4, R5 P1, R6 P2', () => {
    let m = E.createMatch({ players: PLAYERS, profile: LEGACY });
    const dealers = [];
    for (let r = 1; r <= 6; r++) {
      const g = E.startMatchRound(m, seededRng(r));
      dealers.push(g.dealerSeat);
      expect(g.roundNumber).toBe(r);
      expect(g.totalRounds).toBe(6);
      expect(g.bidding.turnSeat).toBe((g.dealerSeat + 1) % 4); // first bidder = next seat after dealer
      m = E.calculateMatchScore(m, win(r % 3 ? 'A' : 'B')).state;
    }
    expect(dealers).toEqual([0, 1, 2, 3, 0, 1]);
    expect(m.status).toBe('COMPLETED');
  });

  test('match lasts exactly six rounds and the cumulative score is kept', () => {
    let m = E.createMatch({ players: PLAYERS, profile: LEGACY });
    const seq = ['A', 'A', 'B', 'A', 'B', 'A'];
    seq.forEach((t, i) => {
      expect(m.status).toBe('IN_PROGRESS');
      const r = E.calculateMatchScore(m, win(t));
      m = r.state;
      if (i < 5) expect(r.events.some((e) => e.type === 'matchCompleted')).toBe(false);
    });
    expect(m).toMatchObject({ status: 'COMPLETED', winnerTeam: 'A', draw: false, scores: { A: 4, B: 2 } });
    expect(m.history).toHaveLength(6);
    expect(m.history[2].summary).toMatchObject({ round: 3, matchScore: { A: 2, B: 1 } });
    expect(() => E.calculateMatchScore(m, win('A'))).toThrow(E.GameError);
  });

  test('state exposes round, totalRounds, matchScore and round results to the next round', () => {
    let m = E.createMatch({ players: PLAYERS, profile: LEGACY });
    m = E.calculateMatchScore(m, win('B')).state;
    const g = E.startMatchRound(m, seededRng(5));
    const v = E.getPlayerGameState(g, 2);
    expect(v).toMatchObject({ round: 2, totalRounds: 6, multiplier: 1, playDirection: 'ANTICLOCKWISE' });
    expect(v.matchScore).toMatchObject({ A: 0, B: 1 });
    expect(v.roundResults).toHaveLength(1);
    expect(v.roundResults[0]).toMatchObject({ round: 1, declarerTeam: 'B', success: true, matchScore: { A: 0, B: 1 } });
  });

  test('tie after round 6 plays one extra round (EXTRA_ROUND), then the higher score wins', () => {
    let m = E.createMatch({ players: PLAYERS, profile: LEGACY });
    ['A', 'B', 'A', 'B', 'A', 'B'].forEach((t) => {
      m = E.calculateMatchScore(m, win(t)).state;
    });
    expect(m.status).toBe('IN_PROGRESS');
    expect(m.roundNumber).toBe(7);
    expect(m.totalRounds).toBe(7);
    expect(m.dealerSeat).toBe(2); // (7-1) % 4
    expect(E.startMatchRound(m, seededRng(3)).totalRounds).toBe(7);
    const end = E.calculateMatchScore(m, win('B')).state;
    expect(end).toMatchObject({ status: 'COMPLETED', winnerTeam: 'B', draw: false, scores: { A: 3, B: 4 } });
  });

  test('a tie after the single extra round is a draw; the extra round is not repeated', () => {
    let m = E.createMatch({ players: PLAYERS, profile: LEGACY });
    ['A', 'B', 'A', 'B', 'A', 'B'].forEach((t) => {
      m = E.calculateMatchScore(m, win(t)).state;
    });
    const r = E.calculateMatchScore(m, result('A', { A: 0, B: 0 }));
    expect(r.state).toMatchObject({ status: 'COMPLETED', winnerTeam: null, draw: true });
    expect(r.events.find((e) => e.type === 'matchCompleted')).toMatchObject({ winnerTeam: null, draw: true });
  });

  test("tieBreak 'DRAW' ends a tied match after six rounds", () => {
    let m = E.createMatch({ players: PLAYERS, profile: { ...LEGACY, tieBreak: 'DRAW' } });
    ['A', 'B', 'A', 'B', 'A', 'B'].forEach((t) => {
      m = E.calculateMatchScore(m, win(t)).state;
    });
    expect(m).toMatchObject({ status: 'COMPLETED', winnerTeam: null, draw: true });
    expect(m.history).toHaveLength(6);
  });

  test('matchRounds is configurable', () => {
    let m = E.createMatch({ players: PLAYERS, profile: { ...LEGACY, matchRounds: 2 } });
    m = E.calculateMatchScore(m, win('A')).state;
    expect(m.status).toBe('IN_PROGRESS');
    m = E.calculateMatchScore(m, win('A')).state;
    expect(m).toMatchObject({ status: 'COMPLETED', winnerTeam: 'A' });
  });
});

describe('all-pass redeal and play direction', () => {
  test('all pass redeals with the next dealer, round number unchanged', () => {
    let s = E.createGame({ players: PLAYERS, dealerSeat: 2, rng: seededRng(4) });
    expect(s.bidding.turnSeat).toBe(3);
    [3, 0, 1, 2].forEach((seat) => {
      s = E.passBid(s, seat).state;
    });
    expect(s.phase).toBe('BIDDING_COMPLETED');
    const r = E.completeAuction(s, seededRng(5));
    expect(r.state).toMatchObject({ phase: 'BIDDING', dealerSeat: 3, redealCount: 1, roundNumber: 1 });
    expect(r.state.bidding.turnSeat).toBe(0); // next seat after the new dealer
    expect(r.state.hands.every((h) => h.length === 4)).toBe(true);
    expect(r.events.find((e) => e.type === 'roundStarted')).toMatchObject({ round: 1, totalRounds: null, dealerSeat: 3 });
  });

  test('bidding, trick play and trick leader follow the anticlockwise order seat -> seat+1', () => {
    let s = E.createGame({ players: PLAYERS, dealerSeat: 1, rng: seededRng(6) });
    expect(s.playDirection).toBe('ANTICLOCKWISE');
    const order = [];
    for (let i = 0; i < 3; i++) {
      order.push(s.bidding.turnSeat);
      s = E.passBid(s, s.bidding.turnSeat).state;
    }
    expect(order).toEqual([2, 3, 0]);
    // finish the auction, play one trick and check the order
    let g = E.createGame({ players: PLAYERS, dealerSeat: 0, rng: seededRng(7) });
    g = E.placeBid(g, 1, 16).state;
    [2, 3, 0].forEach((x) => {
      g = E.passBid(g, x).state;
    });
    g = skipDoubling(E.selectTrump(E.completeAuction(g).state, 1, 'H').state);
    expect(g.turnSeat).toBe(1);
    const seats = [];
    for (let i = 0; i < 4; i++) {
      seats.push(g.turnSeat);
      const legal = E.getLegalCards(g, g.turnSeat);
      g = E.playCard(g, g.turnSeat, legal[0]).state;
    }
    expect(seats).toEqual([1, 2, 3, 0]);
  });
});

describe('robots complete full six-round matches', () => {
  test.each([
    ['EASY', ['EASY', 'EASY', 'EASY', 'EASY']],
    ['MEDIUM', ['MEDIUM', 'MEDIUM', 'MEDIUM', 'MEDIUM']],
    ['HARD', ['HARD', 'HARD', 'HARD', 'HARD']],
    ['EXPERT', ['EXPERT', 'EXPERT', 'EXPERT', 'EXPERT']],
    ['mixed', DIFFS],
  ])('%s: 6 rounds (or 7 on a tie), dealer rotation, scores add up', (name, diffs) => {
    let multipliers = new Set();
    for (let seed = 1; seed <= 6; seed++) {
      const { match, rounds } = playRobotMatch(100 * seed + name.length, diffs, undefined, (st) => multipliers.add(st.result.multiplier));
      expect(match.status).toBe('COMPLETED');
      expect(rounds.length).toBeGreaterThanOrEqual(6);
      expect(rounds.length).toBeLessThanOrEqual(7);
      expect(rounds.length === 7).toBe(match.extraRounds === 1);
      rounds.forEach((st, i) => {
        expect(st.roundNumber).toBe(i + 1);
        expect(st.result.totalPoints).toBe(29);
        expect([1, 2, 4]).toContain(st.result.multiplier);
      });
      const sum = { A: 0, B: 0 };
      match.history.forEach((h) => {
        sum.A += h.result.gamePointsDelta.A;
        sum.B += h.result.gamePointsDelta.B;
      });
      expect(match.scores).toEqual(sum);
      if (rounds.length === 6) expect(match.draw || match.scores.A !== match.scores.B).toBe(true);
      if (match.scores.A !== match.scores.B) expect(match.winnerTeam).toBe(match.scores.A > match.scores.B ? 'A' : 'B');
      else expect(match.draw).toBe(true);
    }
    expect(multipliers.has(1)).toBe(true);
  });

  test('robots do double and redouble across many rounds (HARD/EXPERT) and EASY barely does', () => {
    const count = { easy: 0, strong: 0 };
    for (let seed = 1; seed <= 40; seed++) {
      const strong = playRobotMatch(500 + seed, ['EXPERT', 'HARD', 'EXPERT', 'HARD']);
      const easy = playRobotMatch(900 + seed, ['EASY', 'EASY', 'EASY', 'EASY']);
      strong.rounds.forEach((r) => { if (r.result.multiplier > 1) count.strong += 1; });
      easy.rounds.forEach((r) => { if (r.result.multiplier > 1) count.easy += 1; });
    }
    expect(count.strong).toBeGreaterThan(count.easy);
  });
});
