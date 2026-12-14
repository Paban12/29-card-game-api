'use strict';

const { E, seededRng, PLAYERS, skipDoubling } = require('./helpers');

// Builds a GAME_PLAYING state (declarer seat 1, trump S hidden) and lets tests override pieces.
function playing(over = {}, profile) {
  const rng = seededRng(11);
  let s = E.createGame({ players: PLAYERS, profile, dealerSeat: 0, rng });
  s = E.placeBid(s, 1, 16).state;
  s = E.passBid(s, 2).state;
  s = E.passBid(s, 3).state;
  s = E.passBid(s, 0).state;
  s = E.completeAuction(s).state;
  s = skipDoubling(E.selectTrump(s, 1, 'S').state);
  if (over.hands) s.hands = over.hands;
  if (over.trump) s.trump = { ...s.trump, ...over.trump };
  if (over.turnSeat !== undefined) s.turnSeat = over.turnSeat;
  if (over.trick) s.currentTrick = { leadSeat: over.trick[0].seat, plays: over.trick, revealedBy: over.revealedBy || null };
  return s;
}

const hands = (a, b, c, d) => [a, b, c, d];

describe('follow suit', () => {
  test('must follow lead suit when able', () => {
    const s = playing({
      hands: hands(['7H'], ['KH'], ['AH', '7D'], ['8C']),
      turnSeat: 2,
      trick: [{ seat: 1, card: 'KH' }],
    });
    expect(E.validateFollowSuit(s, 2, '7D')).toMatchObject({ valid: false, code: 'MUST_FOLLOW_SUIT' });
    expect(E.validateCardPlay(s, 2, '7D').valid).toBe(false);
    expect(E.validateCardPlay(s, 2, 'AH').valid).toBe(true);
    expect(E.getLegalCards(s, 2)).toEqual(['AH']);
  });

  test('void player may play anything', () => {
    const s = playing({
      hands: hands(['7H'], ['KH'], ['AD', '7D'], ['8C']),
      turnSeat: 2,
      trick: [{ seat: 1, card: 'KH' }],
    });
    expect(E.getLegalCards(s, 2).sort()).toEqual(['7D', 'AD']);
  });

  test('leader may lead anything; wrong turn and foreign cards are rejected', () => {
    const s = playing();
    const leader = s.turnSeat;
    expect(E.getLegalCards(s, leader)).toHaveLength(8);
    expect(E.validateCardPlay(s, (leader + 1) % 4, s.hands[(leader + 1) % 4][0]).code).toBe('NOT_YOUR_TURN');
    expect(E.validateCardPlay(s, leader, s.hands[(leader + 1) % 4][0]).code).toBe('CARD_NOT_IN_HAND');
    expect(() => E.playCard(s, leader, 'ZZ')).toThrow(E.GameError);
  });
});

describe('trump rules and reveal', () => {
  const base = () =>
    playing({
      hands: hands(['7H'], ['KH'], ['AD', '7S', '9S'], ['8C']),
      turnSeat: 2,
      trick: [{ seat: 1, card: 'KH' }],
    });

  test('hidden trump: void player can request reveal and must then play trump', () => {
    const s = base();
    expect(E.validateReveal(s, 2).valid).toBe(true);
    const r = E.revealTrump(s, 2);
    expect(r.state.phase).toBe('GAME_PLAYING');
    expect(r.state.trump.revealed).toBe(true);
    expect(r.state.currentTrick.revealedBy).toBe(2);
    expect(E.getLegalCards(r.state, 2).sort()).toEqual(['7S', '9S']);
    expect(E.validateTrumpRules(r.state, 2, 'AD')).toMatchObject({ valid: false, code: 'MUST_PLAY_TRUMP' });
    expect(E.validateCardPlay(r.state, 2, '9S').valid).toBe(true);
    expect(r.events[0]).toMatchObject({ type: 'trumpRevealed', suit: 'S', seat: 2 });
  });

  test('reveal not allowed when able to follow suit, when leading, or twice', () => {
    const s = playing({
      hands: hands(['7H'], ['KH'], ['AH', '7S'], ['8C']),
      turnSeat: 2,
      trick: [{ seat: 1, card: 'KH' }],
    });
    expect(E.validateReveal(s, 2).code).toBe('CAN_FOLLOW_SUIT');
    expect(() => E.revealTrump(s, 2)).toThrow(E.GameError);
    expect(E.validateReveal(playing(), playing().turnSeat).valid).toBe(false);
    const b = E.revealTrump(base(), 2).state;
    expect(E.validateReveal(b, 2).code).toBe('ALREADY_REVEALED');
  });

  test('declarerAnytime lets the declarer reveal on its turn', () => {
    const s = playing({}, { revealConditions: { declarerAnytime: true } });
    expect(s.turnSeat).toBe(1);
    expect(E.validateReveal(s, 1).valid).toBe(true);
    expect(E.validateReveal({ ...s, turnSeat: 2 }, 2).valid).toBe(false);
  });

  test('playing a trump-suit card auto-reveals hidden trump', () => {
    const s = base();
    const r = E.playCard(s, 2, '7S');
    expect(r.state.trump.revealed).toBe(true);
    expect(r.events.some((e) => e.type === 'trumpRevealed' && e.reason === 'played')).toBe(true);
  });

  test('discarding a non-trump when hidden does not reveal', () => {
    const r = E.playCard(base(), 2, 'AD');
    expect(r.state.trump.revealed).toBe(false);
  });

  test('mustTrumpWhenCannotFollow applies once trump is revealed', () => {
    const s = playing(
      {
        hands: hands(['7H'], ['KH'], ['AD', '7S'], ['8C']),
        turnSeat: 2,
        trick: [{ seat: 1, card: 'KH' }],
        trump: { revealed: true },
      },
      { mustTrumpWhenCannotFollow: true },
    );
    expect(E.getLegalCards(s, 2)).toEqual(['7S']);
    const free = playing({
      hands: hands(['7H'], ['KH'], ['AD', '7S'], ['8C']),
      turnSeat: 2,
      trick: [{ seat: 1, card: 'KH' }],
      trump: { revealed: true },
    });
    expect(E.getLegalCards(free, 2)).toHaveLength(2);
  });
});

describe('trick winner', () => {
  const trick = (...cs) => ({ plays: cs.map(([seat, card]) => ({ seat, card })) });

  test('highest of lead suit wins without trump', () => {
    expect(E.determineTrickWinner(trick([0, '9H'], [1, 'JH'], [2, 'AH'], [3, 'JD']), null)).toBe(1);
    expect(E.determineTrickWinner(trick([0, '10H'], [1, 'KH'], [2, '7H'], [3, 'QH']), 'S')).toBe(0);
  });

  test('off-suit non-trump cards never win', () => {
    expect(E.determineTrickWinner(trick([0, '7H'], [1, 'JD'], [2, 'JC'], [3, '8H']), 'S')).toBe(3);
  });

  test('trump beats lead suit; highest trump wins', () => {
    expect(E.determineTrickWinner(trick([0, 'JH'], [1, '7S'], [2, 'AH'], [3, '8H']), 'S')).toBe(1);
    expect(E.determineTrickWinner(trick([0, 'JH'], [1, '7S'], [2, '9S'], [3, 'JD']), 'S')).toBe(2);
  });

  test('leading trump: highest trump wins', () => {
    expect(E.determineTrickWinner(trick([0, '10S'], [1, 'JS'], [2, 'AS'], [3, '9S']), 'S')).toBe(1);
  });
});

describe('completing tricks and scoring', () => {
  function fullTrick(s, cards) {
    let st = s;
    cards.forEach(([seat, card]) => {
      st = E.playCard(st, seat, card).state;
    });
    return st;
  }

  test('playing 4 cards moves to TRICK_COMPLETED; completeTrick awards points to winner team', () => {
    const s = playing({
      hands: hands(['9H', '7D'], ['JH', '7C'], ['AH', '7S'], ['10H', '8D']),
      turnSeat: 0,
    });
    s.currentTrick = { leadSeat: 0, plays: [], revealedBy: null };
    const t = fullTrick(s, [[0, '9H'], [1, 'JH'], [2, 'AH'], [3, '10H']]);
    expect(t.phase).toBe('TRICK_COMPLETED');
    expect(t.turnSeat).toBeNull();
    const r = E.completeTrick(t);
    expect(r.state.phase).toBe('GAME_PLAYING');
    expect(r.state.turnSeat).toBe(1);
    expect(r.state.scores.B).toEqual({ points: 3 + 2 + 1 + 1, tricks: 1 });
    expect(r.state.scores.A).toEqual({ points: 0, tricks: 0 });
    expect(r.state.completedTricks).toHaveLength(1);
    expect(r.state.currentTrick).toMatchObject({ leadSeat: 1, plays: [] });
    expect(() => E.completeTrick(r.state)).toThrow(E.GameError);
  });

  test('trump wins trick even when played by off-suit player', () => {
    const s = playing({
      hands: hands(['AH'], ['7S'], ['KH'], ['QH']),
      turnSeat: 0,
    });
    s.currentTrick = { leadSeat: 0, plays: [], revealedBy: null };
    const t = fullTrick(s, [[0, 'AH'], [1, '7S'], [2, 'KH'], [3, 'QH']]);
    expect(E.completeTrick(t).state.scores.B.tricks).toBe(1);
  });

  test('last-trick bonus is added only to the 8th trick winner (configurable)', () => {
    expect(E.calculateLastTrickBonus(8)).toBe(1);
    expect(E.calculateLastTrickBonus(7)).toBe(0);
    expect(E.calculateLastTrickBonus(1)).toBe(0);
    expect(E.calculateLastTrickBonus(8, E.resolveProfile({ lastTrickBonus: 2 }))).toBe(2);

    const mk = (profile) => {
      const s = playing({ hands: hands(['7H'], ['8H'], ['9H'], ['KH']), turnSeat: 0 }, profile);
      s.currentTrick = { leadSeat: 0, plays: [], revealedBy: null };
      s.completedTricks = new Array(7).fill(0).map(() => ({ leadSeat: 0, plays: [], winnerSeat: 0, points: 0 }));
      return fullTrick(s, [[0, '7H'], [1, '8H'], [2, '9H'], [3, 'KH']]);
    };
    const r = E.completeTrick(mk());
    expect(r.state.phase).toBe('ROUND_SCORING');
    expect(r.state.scores.A.points).toBe(2 + 1); // 9H=2 + bonus 1 (seat 2 wins)
    expect(E.completeTrick(mk({ lastTrickBonus: 0 })).state.scores.A.points).toBe(2);
    expect(E.completeTrick(mk({ lastTrickBonus: 3 })).state.scores.A.points).toBe(5);
  });

  function scoringState(aPts, bPts, amount = 16, declarer = 1, multiplier = 1, profile) {
    const s = playing({}, profile);
    s.phase = 'ROUND_SCORING';
    s.scores = { A: { points: aPts, tricks: 4 }, B: { points: bPts, tricks: 4 } };
    s.contract = { amount, teamId: declarer % 2 === 0 ? 'A' : 'B', declarerSeat: declarer, multiplier };
    return s;
  }

  test('contract made when declarer team points >= bid', () => {
    const r = E.calculateContractResult(scoringState(13, 16, 16));
    expect(r).toMatchObject({ made: true, declarerTeam: 'B', winnerTeam: 'B', totalPoints: 29, contractAmount: 16 });
    expect(r.gamePointsDelta).toEqual({ A: 0, B: 1 });
    expect(E.calculateContractResult(scoringState(14, 15, 16)).made).toBe(false);
  });

  test('contract failed: declarer team loses game point; defenders win', () => {
    const r = E.calculateContractResult(scoringState(14, 15, 16));
    expect(r).toMatchObject({ made: false, winnerTeam: 'A' });
    expect(r.gamePointsDelta).toEqual({ A: 0, B: -1 });
  });

  test('multiplier scales game points', () => {
    expect(E.calculateContractResult(scoringState(10, 19, 16, 1, 4)).gamePointsDelta).toEqual({ A: 0, B: 4 });
  });

  test('calculateTeamScore and completeGame', () => {
    const s = scoringState(10, 19);
    expect(E.calculateTeamScore(s, 'B')).toEqual({ points: 19, tricks: 4 });
    const r = E.completeGame(s);
    expect(r.state.phase).toBe('GAME_COMPLETED');
    expect(r.state.result.made).toBe(true);
    expect(() => E.completeGame(r.state)).toThrow(E.GameError);
  });
});

describe('match score', () => {
  const result = (winner, declarer, made, delta) => ({ winnerTeam: winner, declarerTeam: declarer, made, gamePointsDelta: delta });

  test('single round match ends after one round', () => {
    const m = E.createMatch({ players: PLAYERS, profile: { matchMode: 'single' } });
    const r = E.calculateMatchScore(m, result('B', 'B', true, { A: 0, B: 1 }));
    expect(r.state.status).toBe('COMPLETED');
    expect(r.state.winnerTeam).toBe('B');
    expect(r.state.scores).toEqual({ A: 0, B: 1 });
    expect(() => E.calculateMatchScore(r.state, result('B', 'B', true, { A: 0, B: 1 }))).toThrow(E.GameError);
  });

  test('multi round match runs until the target score, rotating dealers', () => {
    let m = E.createMatch({ players: PLAYERS, profile: { matchMode: 'multi', targetScore: 3 }, dealerSeat: 0 });
    for (let i = 0; i < 2; i++) {
      m = E.calculateMatchScore(m, result('A', 'A', true, { A: 1, B: 0 })).state;
      expect(m.status).toBe('IN_PROGRESS');
      expect(m.dealerSeat).toBe(i + 1);
      expect(m.roundNumber).toBe(i + 2);
    }
    const g = E.startMatchRound(m, seededRng(2));
    expect(g.roundNumber).toBe(3);
    expect(g.dealerSeat).toBe(2);
    expect(g.matchScore).toEqual({ A: 2, B: 0, target: 3 });
    m = E.calculateMatchScore(m, result('A', 'A', true, { A: 1, B: 0 })).state;
    expect(m).toMatchObject({ status: 'COMPLETED', winnerTeam: 'A' });
  });

  test('reaching the negative target loses the match', () => {
    let m = E.createMatch({ players: PLAYERS, profile: { matchMode: 'multi', targetScore: 2 } });
    m = E.calculateMatchScore(m, result('B', 'A', false, { A: -1, B: 0 })).state;
    m = E.calculateMatchScore(m, result('B', 'A', false, { A: -1, B: 0 })).state;
    expect(m).toMatchObject({ status: 'COMPLETED', winnerTeam: 'B' });
  });

  test('maxRounds ends the match by higher score', () => {
    let m = E.createMatch({ players: PLAYERS, profile: { matchMode: 'multi', targetScore: 10, maxRounds: 2 } });
    m = E.calculateMatchScore(m, result('A', 'A', true, { A: 1, B: 0 })).state;
    m = E.calculateMatchScore(m, result('B', 'B', true, { A: 0, B: 1 })).state;
    expect(m.status).toBe('COMPLETED');
  });
});
